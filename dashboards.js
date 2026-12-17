// ============================================================
//  dashboards.js — dashboards configuráveis (declarativos)
//
//  Um dashboard é uma lista de WIDGETS que um cliente pode editar sem
//  mexer no HTML. Cada widget é um objeto simples:
//
//  {
//    id: 'w_vazao',          // chave única
//    tipo: 'gauge',          // gauge | contador | linha | barra | botao | indicador
//    titulo: 'Vazão',
//    fonte: { dispositivo: 'principal', canal: 'vazao_lpm' },
//    unidade: 'L/min',
//    formato: { casas: 2 },
//    acao: { comando: 'ligar', valor: null },   // só para tipo 'botao'
//    ordem: 10,
//    largura: 'meia' | 'cheia' | '1/3',
//    cor: '#38bdf8',          // opcional
//    opcoes: { ... }          // específico do tipo
//  }
//
//  "fonte" pode ser:
//    { dispositivo: 'id', canal: 'vazao_lpm' }    -> leitura em tempo real
//    { historico: 'vazao_lpm' }                    -> série do /api/historico
//    { api: '/api/consumo/horas' }                 -> curva já calculada
//
//  O endpoint GET /api/dashboard entrega o JSON e o frontend renderiza.
//  Assim "expandir dashbaords" vira: adicionar um widget na lista (ou pela
//  API/arquivo de config) e o dashboard aparece — sem editar HTML.
// ============================================================

const path = require('path');
const { slug, lerJSON, gravarJSON } = require('./ferramentas');

const TIPOS_WIDGET = {
  gauge:     { nome: 'Gauge (medidor)',      precisa: ['dispositivo', 'canal'] },
  contador:  { nome: 'Contador (valor atual)', precisa: ['dispositivo', 'canal'] },
  indicador: { nome: 'Indicador (liga/desliga)', precisa: ['dispositivo', 'canal'] },
  linha:     { nome: 'Gráfico de linha',      precisa: ['historico'] },
  barra:     { nome: 'Gráfico de barras',     precisa: ['api'] },
  botao:     { nome: 'Botão de acionamento',  precisa: ['dispositivo', 'comando'] },
};

// Widgets padrão (espelham o dashboard atual do CONTROL_VAS)
function widgetsPadrao () {
  return [
    { id: 'w_vazao', tipo: 'gauge', titulo: 'Vazão instantânea', ordem: 1, largura: 'cheia',
      fonte: { dispositivo: 'principal', canal: 'vazao_lpm' }, unidade: 'L/min', formato: { casas: 2 }, cor: '#38bdf8' },
    { id: 'w_total', tipo: 'contador', titulo: 'Total consumido', ordem: 2, largura: '1/3',
      fonte: { dispositivo: 'principal', canal: 'total_l' }, unidade: 'L', formato: { casas: 2 }, cor: '#22c55e' },
    { id: 'w_temp', tipo: 'gauge', titulo: 'Temperatura', ordem: 3, largura: '1/3',
      fonte: { dispositivo: 'principal', canal: 'temp_c' }, unidade: '°C', formato: { casas: 1 }, cor: '#f59e0b' },
    { id: 'w_umid', tipo: 'gauge', titulo: 'Umidade', ordem: 4, largura: '1/3',
      fonte: { dispositivo: 'principal', canal: 'umid_pct' }, unidade: '%', formato: { casas: 1 }, cor: '#a78bfa' },
    { id: 'w_pres', tipo: 'gauge', titulo: 'Pressão', ordem: 5, largura: '1/3',
      fonte: { dispositivo: 'principal', canal: 'pres_hpa' }, unidade: 'hPa', formato: { casas: 1 }, cor: '#f472b6' },
    { id: 'w_hist_vazao', tipo: 'linha', titulo: 'Histórico de vazão', ordem: 10, largura: 'cheia',
      fonte: { historico: 'vazao_lpm' }, unidade: 'L/min', cor: '#38bdf8', opcoes: { janelaMin: 60 } },
    { id: 'w_horas', tipo: 'barra', titulo: 'Consumo por hora do dia', ordem: 11, largura: 'cheia',
      fonte: { api: '/api/consumo/horas?dias=7' }, unidade: 'L', cor: '#22c55e' },
    { id: 'w_cmd_reset', tipo: 'botao', titulo: 'Reiniciar hidrômetro', ordem: 20, largura: '1/3',
      fonte: { dispositivo: 'principal' }, acao: { comando: 'reset' }, opcoes: { estilo: 'perigo' } },
  ];
}

function criarDashboards (opts = {}) {
  const log = opts.log || ((...a) => console.log('[DASH]', ...a));
  const dataDir = opts.dataDir || path.join(__dirname, 'data');
  const arquivo = opts.arquivo || path.join(dataDir, 'dashboards.json');

  const dashboards = new Map();  // id -> dashboard

  function normalizarWidget (w, idx = 0) {
    if (!w || typeof w !== 'object') throw new Error('widget inválido');
    const tipo = String(w.tipo || '').toLowerCase();
    if (!TIPOS_WIDGET[tipo]) throw new Error('tipo de widget desconhecido: ' + w.tipo);
    const fonte = (w.fonte && typeof w.fonte === 'object') ? { ...w.fonte } : {};
    const id = w.id ? slug(w.id) : 'w_' + tipo + '_' + idx + '_' + Math.random().toString(16).slice(2, 6);
    return {
      id,
      tipo,
      titulo: String(w.titulo || tipo),
      ordem: Number.isFinite(Number(w.ordem)) ? Number(w.ordem) : (idx + 1) * 10,
      largura: ['cheia', 'meia', '1/3'].includes(w.largura) ? w.largura : 'meia',
      fonte,
      acao: (w.acao && typeof w.acao === 'object') ? { ...w.acao } : undefined,
      unidade: w.unidade || '',
      formato: (w.formato && typeof w.formato === 'object') ? { ...w.formato } : { casas: 2 },
      cor: w.cor || '#38bdf8',
      opcoes: (w.opcoes && typeof w.opcoes === 'object') ? { ...w.opcoes } : {},
    };
  }

  function validarWidget (w) {
    const regra = TIPOS_WIDGET[w.tipo];
    if (!regra) throw new Error('tipo de widget desconhecido: ' + w.tipo);
    for (const campo of regra.precisa) {
      if (w.tipo === 'botao' && campo === 'comando') {
        if (!w.acao || !w.acao.comando) throw new Error('widget botao precisa de acao.comando');
        continue;
      }
      if (w.tipo === 'linha' && campo === 'historico') {
        if (!w.fonte || !w.fonte.historico) throw new Error('widget linha precisa de fonte.historico');
        continue;
      }
      if (w.tipo === 'barra' && campo === 'api') {
        if (!w.fonte || !w.fonte.api) throw new Error('widget barra precisa de fonte.api');
        continue;
      }
      if (campo === 'dispositivo' || campo === 'canal') {
        if (!w.fonte || !w.fonte[campo]) throw new Error('widget ' + w.tipo + ' precisa de fonte.' + campo);
      }
    }
    return true;
  }

  function carregar () {
    const cfg = lerJSON(arquivo, null);
    if (cfg && Array.isArray(cfg.dashboards) && cfg.dashboards.length) {
      for (const d of cfg.dashboards) {
        if (!d || !d.id) continue;
        const widgets = (Array.isArray(d.widgets) ? d.widgets : []).map((w, i) => {
          try { return normalizarWidget(w, i); } catch (e) { log('widget inválido ignorado:', e.message); return null; }
        }).filter(Boolean).sort((a, b) => a.ordem - b.ordem);
        dashboards.set(d.id, {
          id: d.id,
          nome: String(d.nome || d.id),
          site: d.site || 'default',
          padrao: d.padrao === true,
          widgets,
          criadoEm: d.criadoEm,
          atualizadoEm: d.atualizadoEm,
        });
      }
    } else {
      // Cria dashboard padrão
      dashboards.set('padrao', {
        id: 'padrao',
        nome: 'Dashboard principal',
        site: 'default',
        padrao: true,
        widgets: widgetsPadrao().map((w, i) => normalizarWidget(w, i)).sort((a, b) => a.ordem - b.ordem),
        criadoEm: new Date().toISOString(),
        atualizadoEm: new Date().toISOString(),
      });
      salvar();
    }
    log('carregados', dashboards.size, 'dashboard(s)');
  }

  function salvar () {
    gravarJSON(arquivo, {
      _versao: 1,
      atualizadoEm: new Date().toISOString(),
      dashboards: [...dashboards.values()],
    });
  }

  function listar () {
    return [...dashboards.values()].map((d) => ({
      id: d.id, nome: d.nome, site: d.site, padrao: d.padrao,
      totalWidgets: d.widgets.length,
      atualizadoEm: d.atualizadoEm,
    }));
  }

  function obter (id) { return dashboards.get(id) || null; }

  function buscarPorSite (site, idPreferido) {
    if (idPreferido && dashboards.has(idPreferido)) return dashboards.get(idPreferido);
    for (const d of dashboards.values()) if (d.site === site) return d;
    for (const d of dashboards.values()) if (d.padrao) return d;
    return dashboards.get('padrao') || null;
  }

  function criar (d) {
    if (!d || !d.id) throw new Error('dashboard precisa de id');
    const id = slug(d.id);
    if (dashboards.has(id)) throw new Error('dashboard já existe: ' + id);
    const widgets = (Array.isArray(d.widgets) ? d.widgets : []).map((w, i) => {
      const n = normalizarWidget(w, i);
      validarWidget(n);
      return n;
    }).sort((a, b) => a.ordem - b.ordem);
    const novo = {
      id,
      nome: String(d.nome || id),
      site: d.site ? slug(d.site) : 'default',
      padrao: d.padrao === true,
      widgets,
      criadoEm: new Date().toISOString(),
      atualizadoEm: new Date().toISOString(),
    };
    dashboards.set(id, novo);
    salvar();
    log('dashboard criado:', id, '(' + widgets.length + ' widgets)');
    return novo;
  }

  function atualizar (id, patch = {}) {
    const d = dashboards.get(id);
    if (!d) throw new Error('dashboard não encontrado: ' + id);
    if (patch.widgets !== undefined) {
      if (!Array.isArray(patch.widgets)) throw new Error('widgets deve ser array');
      d.widgets = patch.widgets.map((w, i) => { const n = normalizarWidget(w, i); validarWidget(n); return n; })
        .sort((a, b) => a.ordem - b.ordem);
    }
    if (patch.nome !== undefined) d.nome = String(patch.nome);
    if (patch.site !== undefined) d.site = slug(patch.site);
    if (patch.padrao !== undefined) d.padrao = patch.padrao === true;
    d.atualizadoEm = new Date().toISOString();
    salvar();
    return d;
  }

  function remover (id) {
    if (!dashboards.has(id)) return false;
    dashboards.delete(id);
    salvar();
    return true;
  }

  // ---------- adicionar/remover widget direto (atalho prático) ----------
  function adicionarWidget (dashboardId, widget) {
    const d = dashboards.get(dashboardId);
    if (!d) throw new Error('dashboard não encontrado: ' + dashboardId);
    const idx = d.widgets.length;
    const n = normalizarWidget(widget, idx);
    validarWidget(n);
    // garante id único dentro do dashboard
    let id = n.id; let i = 1;
    while (d.widgets.some((x) => x.id === id)) { id = n.id + '_' + (++i); n.id = id; }
    d.widgets.push(n);
    d.widgets.sort((a, b) => a.ordem - b.ordem);
    d.atualizadoEm = new Date().toISOString();
    salvar();
    log('widget', n.id, 'adicionado em', dashboardId);
    return n;
  }

  function removerWidget (dashboardId, widgetId) {
    const d = dashboards.get(dashboardId);
    if (!d) throw new Error('dashboard não encontrado: ' + dashboardId);
    const antes = d.widgets.length;
    d.widgets = d.widgets.filter((w) => w.id !== widgetId);
    if (d.widgets.length === antes) return false;
    d.atualizadoEm = new Date().toISOString();
    salvar();
    return true;
  }

  function atualizarWidget (dashboardId, widgetId, patch = {}) {
    const d = dashboards.get(dashboardId);
    if (!d) throw new Error('dashboard não encontrado: ' + dashboardId);
    const i = d.widgets.findIndex((w) => w.id === widgetId);
    if (i < 0) throw new Error('widget não encontrado: ' + widgetId);
    const atual = d.widgets[i];
    const fundido = {
      ...atual,
      ...(patch.titulo !== undefined ? { titulo: String(patch.titulo) } : {}),
      ...(patch.ordem !== undefined ? { ordem: Number(patch.ordem) || atual.ordem } : {}),
      ...(patch.largura !== undefined ? { largura: patch.largura } : {}),
      ...(patch.fonte !== undefined ? { fonte: { ...patch.fonte } } : {}),
      ...(patch.acao !== undefined ? { acao: { ...patch.acao } } : {}),
      ...(patch.unidade !== undefined ? { unidade: patch.unidade } : {}),
      ...(patch.formato !== undefined ? { formato: { ...patch.formato } } : {}),
      ...(patch.cor !== undefined ? { cor: patch.cor } : {}),
      ...(patch.opcoes !== undefined ? { opcoes: { ...patch.opcoes } } : {}),
    };
    const n = normalizarWidget(fundido, i);
    n.id = widgetId;   // preserva id
    validarWidget(n);
    d.widgets[i] = n;
    d.widgets.sort((a, b) => a.ordem - b.ordem);
    d.atualizadoEm = new Date().toISOString();
    salvar();
    return n;
  }

  // ---------- resolução de dados (server.js chama para montar a resposta) ----------
  // `ctx` deve fornecer: leituraDe(dispositivoId) -> objeto de dados atual,
  // historicoDe(canal) -> [{t, v}] e apiLocal(caminho) -> objeto (opcional)
  function valosWidget (w, ctx) {
    const f = w.fonte || {};
    if (w.tipo === 'gauge' || w.tipo === 'contador' || w.tipo === 'indicador') {
      const dados = ctx && typeof ctx.leituraDe === 'function' ? ctx.leituraDe(f.dispositivo) : null;
      const v = dados && dados[f.canal] !== undefined ? Number(dados[f.canal]) : null;
      return { valor: Number.isFinite(v) ? v : null };
    }
    if (w.tipo === 'botao') {
      const dados = ctx && typeof ctx.leituraDe === 'function' ? ctx.leituraDe(f.dispositivo) : null;
      return { estado: dados || null };
    }
    if (w.tipo === 'linha') {
      const serie = ctx && typeof ctx.historicoDe === 'function' ? ctx.historicoDe(f.historico) : [];
      return { serie: serie || [] };
    }
    if (w.tipo === 'barra') {
      const resp = ctx && typeof ctx.apiLocal === 'function' ? ctx.apiLocal(f.api) : null;
      return { dados: resp || null };
    }
    return {};
  }

  function montarResposta (id, ctx) {
    const d = obter(id) || buscarPorSite('default');
    if (!d) return { id: null, widgets: [] };
    return {
      id: d.id,
      nome: d.nome,
      site: d.site,
      padrao: d.padrao,
      atualizadoEm: d.atualizadoEm,
      widgets: d.widgets.map((w) => ({
        ...w,
        valores: valosWidget(w, ctx),
      })),
    };
  }

  carregar();

  return {
    carregar, salvar,
    listar, obter, buscarPorSite, criar, atualizar, remover,
    adicionarWidget, removerWidget, atualizarWidget,
    montarResposta,
    TIPOS_WIDGET,
    arquivos: { dashboards: arquivo },
  };
}

module.exports = { criarDashboards, TIPOS_WIDGET, widgetsPadrao };
