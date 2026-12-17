// ============================================================
//  ferramentas.js — ferramentas utilitárias (comuns a todos os módulos)
//  - IDs determinísticos
//  - normalizadores de números/texto
//  - datas ISO em fuso local
//  - leitura/gravação de JSON de forma atômica (evita arquivo corrompido)
// ============================================================

const fs = require('fs');
const path = require('path');

function numero (v, def = 0) {
  if (v === null || v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

// Slug estável para identificador de site/dispositivo (sem acento, sem espaço)
function slug (s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Data local no formato YYYY-MM-DD (mesmo critério de diaISO em server.js)
function diaISO (ms) {
  const d = new Date(ms || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function lerJSON (arquivo, def) {
  try {
    if (!arquivo || !fs.existsSync(arquivo)) return def;
    const txt = fs.readFileSync(arquivo, 'utf8');
    if (!txt.trim()) return def;
    return JSON.parse(txt);
  } catch (e) {
    console.log('[TOOLS] falha ao ler', arquivo, e.message);
    return def;
  }
}

// Escrita atômica: grava num .tmp e depois renomeia (evita JSON meia-boca)
function gravarJSON (arquivo, obj) {
  try {
    fs.mkdirSync(path.dirname(arquivo), { recursive: true });
    const tmp = arquivo + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    fs.renameSync(tmp, arquivo);
    return true;
  } catch (e) {
    console.log('[TOOLS] falha ao gravar', arquivo, e.message);
    return false;
  }
}

module.exports = { numero, slug, diaISO, lerJSON, gravarJSON };
