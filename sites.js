// ============================================================
//  sites.js — multi-site: um site (marca) por cliente
//
//  Cada "site" tem identidade visual própria:
//    id, nome, slug, dominio, logoUrl, faviconUrl, corPrimaria, corSecundaria,
//    tema, titulo, subtitulo, contato, rodape, siteId/dispositivos etc.
//
//  Resolução (qual site mostrar) — nesta ordem:
//    1. ?site=<slug> na URL
//    2. header X-Site (útil para proxy reverso)
//    3. Host/Origin (ex.: clienteA.controlvas.com.br)
//    4. SITE_PADRAO (env)
//    5. "default"
//
//  O index.html faz GET /api/site no carregamento e aplica:
//    - title
//    - logo (troca o SVG da marca)
//    - cores (--azul, --azul2, --roxo, etc)
//    - nome curto e subtítulo do <h1>
//  Ou seja, criar um site novo = cadastrar um objeto (ou editar JSON) e
//  apontar o domínio/subdomínio para esta instância — sem novo código.
//
//  Persistência: data/sites.json
// ============================================================

const path = require('path');
const { slug, lerJSON, gravarJSON } = require('./ferramentas');

const TEMA_PADRAO = {
  corPrimaria: '#38bdf8',    // azul ciano
  corSecundaria: '#a78bfa',  // roxo
  corSucesso: '#22c55e',
  corAlerta: '#f59e0b',
  corPerigo: '#ef4444',
  fundo: '#050912',
  tema: 'escuro',            // escuro | claro
};

function siteDefault (nome = 'CONTROL_VAS') {
  return {
    id: 'default',
    nome,
    titulo: nome,
    subtitulo: 'Hidrômetro inteligente',
    logoUrl: '',             // vazio = usa o logo SVG embutido
    faviconUrl: '',
    corPrimaria: TEMA_PADRAO.corPrimaria,
    corSecundaria: TEMA_PADRAO.corSecundaria,
    tema: 'escuro',
    site: 'default',        // agrupamento de dispositivos/dashboards
    dominio: '',             // ex.: agua.cliente.com.br (opcional, só p/ resolver)
    contato: '',
    rodape: '',
    ativo: true,
  };
}

function criarSites (opts = {}) {
  const log = opts.log || ((...a) => console.log('[SITES]', ...a));
  const dataDir = opts.dataDir || path.join(__dirname, 'data');
  const arquivo = opts.arquivo || path.join(dataDir, 'sites.json');
  const padraoId = opts.padrao || process.env.SITE_PADRAO || 'default';

  const sites = new Map();

  function normalizar (s, idx = 0) {
    if (!s || typeof s !== 'object') throw new Error('site inválido');
    const base = siteDefault(s.nome || s.id || 'Site ' + (idx + 1));
    const id = s.id ? slug(s.id) : slug(s.nome || base.id);
    if (!id) throw new Error('site precisa de id/nome');
    return {
      ...base,
      ...s,
      id,
      nome: String(s.nome || id),
      titulo: String(s.titulo || s.nome || id),
      subtitulo: s.subtitulo !== undefined ? String(s.subtitulo) : base.subtitulo,
      logoUrl: s.logoUrl ? String(s.logoUrl) : '',
      faviconUrl: s.faviconUrl ? String(s.faviconUrl) : '',
      corPrimaria: s.corPrimaria || base.corPrimaria,
      corSecundaria: s.corSecundaria || base.corSecundaria,
      tema: s.tema === 'claro' ? 'claro' : 'escuro',
      site: s.site ? slug(s.site) : 'default',
      dominio: s.dominio ? String(s.dominio).toLowerCase().trim() : '',
      contato: s.contato ? String(s.contato) : '',
      rodape: s.rodape ? String(s.rodape) : '',
      ativo: s.ativo !== false,
      atualizadoEm: new Date().toISOString(),
    };
  }

  function carregar () {
    const cfg = lerJSON(arquivo, null);
    if (cfg && Array.isArray(cfg.sites) && cfg.sites.length) {
      cfg.sites.forEach((s, i) => {
        try { const n = normalizar(s, i); sites.set(n.id, n); } catch (e) { log('site ignorado:', e.message); }
      });
    }
    if (!sites.has('default')) {
      sites.set('default', { ...siteDefault(), criadoEm: new Date().toISOString(), atualizadoEm: new Date().toISOString() });
      salvar();
    }
    // garante o site padrão requerido (se o env aponta outro)
    if (padraoId && !sites.has(padraoId)) { /* não cria — deixa o fallback "default" */ }
    log('carregados', sites.size, 'site(s)');
  }

  function salvar () {
    gravarJSON(arquivo, {
      _versao: 1,
      atualizadoEm: new Date().toISOString(),
      sites: [...sites.values()],
    });
  }

  function listar () {
    return [...sites.values()].map((s) => ({ ...s }));
  }
  function obter (id) { return sites.get(slug(id)) || null; }

  function criar (s) {
    const n = normalizar(s || {});
    if (sites.has(n.id)) throw new Error('site já existe: ' + n.id);
    n.criadoEm = new Date().toISOString();
    n.atualizadoEm = n.criadoEm;
    sites.set(n.id, n);
    salvar();
    log('site criado:', n.id, '(' + n.nome + ')');
    return n;
  }

  function atualizar (id, patch = {}) {
    const s = sites.get(slug(id));
    if (!s) throw new Error('site não encontrado: ' + id);
    const campos = ['nome', 'titulo', 'subtitulo', 'logoUrl', 'faviconUrl', 'corPrimaria', 'corSecundaria',
      'tema', 'site', 'dominio', 'contato', 'rodape', 'ativo'];
    const fundido = { ...s };
    for (const c of campos) {
      if (patch[c] !== undefined) fundido[c] = patch[c];
    }
    const n = normalizar(fundido);
    n.id = s.id;   // id fixo
    n.atualizadoEm = new Date().toISOString();
    sites.set(s.id, n);
    salvar();
    return n;
  }

  function remover (id) {
    const k = slug(id);
    if (k === 'default') throw new Error('o site padrão não pode ser removido');
    if (!sites.has(k)) return false;
    sites.delete(k);
    salvar();
    return true;
  }

  // Resolve qual site usar para um pedido
  function resolver (req) {
    const q = req && req.query ? req.query.site : null;
    if (q && sites.has(slug(q))) return sites.get(slug(q));

    const hSite = req && req.headers ? req.headers['x-site'] : null;
    if (hSite && sites.has(slug(hSite))) return sites.get(slug(hSite));

    const host = req && req.headers ? String(req.headers.host || '').split(':')[0].toLowerCase() : '';
    if (host) {
      for (const s of sites.values()) {
        if (s.dominio && s.dominio.toLowerCase() === host) return s;
      }
    }
    if (sites.has(padraoId)) return sites.get(padraoId);
    return sites.get('default');
  }

  carregar();

  return {
    carregar, salvar,
    listar, obter, criar, atualizar, remover, resolver,
    TEMA_PADRAO,
    arquivos: { sites: arquivo },
  };
}

module.exports = { criarSites, TEMA_PADRAO, siteDefault };
