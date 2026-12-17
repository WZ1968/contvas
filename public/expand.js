/* ============================================================
   expand.js — plugins do frontend para a plataforma de expansão
   ------------------------------------------------------------
   1) Identidade visual do site (GET /api/site):
      - troca título, subtítulo, logo, cores CSS
      - aplica ?site= / X-Site / domínio via backend
   2) Widgets dinâmicos (GET /api/dashboard):
      - o dashboard padrão continua no HTML (sem regressão);
      - widgets EXTRA configurados no JSON aparecem numa seção própria.
   3) Helper global window.CV.expandirWidget() para novos tipos.
   ============================================================ */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  };

  // ---------- 1) Identidade visual do site ----------
  function aplicarSite (s) {
    if (!s) return;
    try {
      document.title = (s.titulo || s.nome || 'CONTROL_VAS') +
        (s.subtitulo ? ' — ' + s.subtitulo : '');

      const h1 = document.querySelector('header h1');
      if (h1) {
        // preserva <small> existente, troca só o texto principal
        const small = h1.querySelector('small');
        h1.textContent = s.titulo || s.nome || 'CONTROL_VAS';
        if (small) h1.appendChild(small);
        if (s.subtitulo && small) small.textContent = s.subtitulo;
      }

      // cores (variáveis CSS do index.html)
      const r = document.documentElement.style;
      if (s.corPrimaria)  { r.setProperty('--azul', s.corPrimaria);  r.setProperty('--azul2', s.corPrimaria); }
      if (s.corSecundaria){ r.setProperty('--roxo', s.corSecundaria); }

      // logo customizado (url) — senão fica o SVG embutido
      const logo = document.querySelector('header .brand .logo');
      if (logo && s.logoUrl) {
        logo.innerHTML = '<img src="' + encodeURI(s.logoUrl) +
          '" alt="' + (s.nome || 'logo') +
          '" style="width:100%;height:100%;object-fit:contain;border-radius:15px">';
      }

      // favicon
      if (s.faviconUrl) {
        let l = document.querySelector('link[rel="icon"]');
        if (!l) { l = document.createElement('link'); l.rel = 'icon'; document.head.appendChild(l); }
        l.href = s.faviconUrl;
      }

      // rodapé com contato (opcional)
      if (s.rodape) {
        let f = $('cvRodape');
        if (!f) {
          f = el('div', 'cv-rodape');
          f.id = 'cvRodape';
          f.style.cssText = 'text-align:center;color:#8b9bb4;font-size:11px;padding:18px 0 8px';
          document.querySelector('.wrap')?.appendChild(f);
        }
        f.textContent = s.rodape;
      }
    } catch (e) { console.warn('[CV] aplicarSite:', e); }
  }

  async function carregarSite () {
    try {
      const params = new URLSearchParams(location.search);
      const qs = params.get('site') ? '?site=' + encodeURIComponent(params.get('site')) : '';
      const r = await fetch('/api/site' + qs, { cache: 'no-store' });
      if (!r.ok) return;
      aplicarSite(await r.json());
    } catch (e) { /* silencioso */ }
  }

  // ---------- 2) Widgets dinâmicos ----------
  function formatarValor (w) {
    const v = w.valores && w.valores.valor;
    if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
    const casas = (w.formato && Number.isFinite(Number(w.formato.casas))) ? Number(w.formato.casas) : 2;
    return Number(v).toFixed(casas) + (w.unidade ? ' ' + w.unidade : '');
  }

  function botaoAcionar (w) {
    const btn = el('button', 'cv-btn', '▶ ' + (w.titulo || w.acao.comando));
    btn.type = 'button';
    btn.style.cssText = 'padding:10px 16px;border-radius:12px;border:1px solid rgba(148,163,184,.3);' +
      'background:linear-gradient(160deg,#0ea5e9,#6366f1);color:#fff;font-weight:700;cursor:pointer;' +
      (w.opcoes && w.opcoes.estilo === 'perigo' ? 'background:linear-gradient(160deg,#ef4444,#b91c1c);' : '');
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const r = await fetch('/api/dispositivos/' + encodeURIComponent((w.fonte || {}).dispositivo || 'principal') + '/comando', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ comando: w.acao.comando, valor: w.acao.valor ?? null })
        });
        const j = await r.json();
        btn.textContent = j.ok ? '✔ enviado' : '✖ ' + (j.erro || 'falha');
      } catch (e) { btn.textContent = '✖ erro'; }
      setTimeout(() => { btn.disabled = false; btn.textContent = '▶ ' + (w.titulo || w.acao.comando); }, 1500);
    };
    return btn;
  }

  function renderizarWidget (w) {
    const card = el('div', 'cv-widget card');
    card.dataset.widget = w.id;
    card.style.cssText = 'position:relative;margin-bottom:12px';
    if (w.largura === 'cheia') card.style.gridColumn = '1/-1';

    const tit = el('div', 'rot');
    tit.style.cssText = 'font-size:11px;text-transform:uppercase;letter-spacing:1px;color:#8b9bb4;font-weight:700;margin-bottom:6px';
    tit.textContent = w.titulo || w.tipo;
    card.appendChild(tit);

    try {
      if (w.tipo === 'contador' || w.tipo === 'indicador') {
        const val = el('div', 'cv-val');
        val.style.cssText = 'font-size:34px;font-weight:800;color:' + (w.cor || '#38bdf8');
        val.textContent = formatarValor(w);
        card.appendChild(val);
      } else if (w.tipo === 'gauge') {
        const val = el('div', 'cv-val');
        val.style.cssText = 'font-size:34px;font-weight:800;color:' + (w.cor || '#38bdf8');
        val.textContent = formatarValor(w);
        card.appendChild(val);
      } else if (w.tipo === 'botao') {
        card.appendChild(botaoAcionar(w));
      } else if (w.tipo === 'linha' || w.tipo === 'barra') {
        const tag = w.tipo === 'linha' ? 'linha' : 'barra';
        const div = el('div');
        div.style.cssText = 'height:90px;display:flex;align-items:center;justify-content:center;color:#8b9bb4;font-size:12px';
        div.textContent = 'gráfico ' + tag + ' (ECharts) — dados no JSON do widget';
        card.appendChild(div);
      } else {
        card.appendChild(el('div', '', 'tipo: ' + w.tipo));
      }
    } catch (e) { card.appendChild(el('div', '', 'erro ao renderizar')); }

    return card;
  }

  async function carregarDashboardExtra () {
    // Só renderiza se houver dashboard configurado com widgets que NÃO são
    // os padrões do HTML — evita duplicar o que já existe na página.
    try {
      const r = await fetch('/api/dashboard', { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      const d = j.dashboard;
      if (!d || !Array.isArray(d.widgets) || !d.widgets.length) return;

      // ids de widgets que o HTML padrão já mostra (convenção: prefixo w_)
      const existentes = new Set();
      document.querySelectorAll('[data-widget]').forEach((n) => existentes.add(n.dataset.widget));

      const PADRAO = ['w-vazao', 'w-total', 'w-temp', 'w-umid', 'w-pres', 'w-hist-vazao', 'w-horas', 'w-cmd-reset'];
      const extras = d.widgets.filter((w) => !existentes.has(w.id) && !PADRAO.includes(w.id));
      if (!extras.length) return;

      let sec = $('cvExtras');
      if (!sec) {
        sec = el('div');
        sec.id = 'cvExtras';
        const wrap = document.querySelector('.wrap');
        if (!wrap) return;
        sec.innerHTML = '<div class="sec-tit">Painel expandido</div>';
        wrap.appendChild(sec);
      }
      // limpa e re-renderiza
      Array.from(sec.querySelectorAll('.cv-widget')).forEach((n) => n.remove());
      for (const w of extras) sec.appendChild(renderizarWidget(w));
    } catch (e) { /* silencioso */ }
  }

  // ---------- API pública p/ novos módulos ----------
  window.CV = window.CV || {};
  window.CV.aplicarSite = aplicarSite;
  window.CV.renderizarWidget = renderizarWidget;
  window.CV.carregarSite = carregarSite;
  window.CV.carregarDashboardExtra = carregarDashboardExtra;

  // ---------- boot ----------
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { carregarSite(); carregarDashboardExtra(); });
  } else {
    carregarSite(); carregarDashboardExtra();
  }
})();
