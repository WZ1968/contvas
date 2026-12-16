// ============================================================
//  ROTEIRO DE SIMULACAO - controla o servidor de simulacao
//  (rodar com o alarme-sim.js ativo em http://localhost:8090)
//  Faz:
//   1) alimenta 3 "dias" de consumo normal (10 L, 12 L, 11 L)
//   2) confere que a curva ficou "pronta"
//   3) simula um PICO (amarelo)
//   4) simula uma VAZAO SUSTENTADA (vermelho)
//   5) simula o retorno ao normal (verde)
// ============================================================

const base = process.env.SIM_URL || 'http://localhost:8090';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(p) {
  const r = await fetch(base + p, { cache: 'no-store' });
  return r.json();
}
async function post(p, body) {
  const r = await fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return r.json();
}
async function amostra(vazao, total) {
  // injeta uma leitura como se fosse o ESP (o servidor simulado aceita via /api/sim/leitura)
  return post('/api/sim/leitura', { vazao_lpm: vazao, total_l: total });
}
function imprime(titulo, r) {
  console.log('\n=== ' + titulo + ' ===');
  console.log('nivel:', r.nivel, '| motivo:', r.motivo);
  if (r.curva) {
    console.log('curva: pronta=' + r.curva.pronta + ' dias=' + r.curva.dias +
      ' picoDiario=' + r.curva.picoDiario +
      ' limAmarelo=' + r.curva.limiarAmareloDiario +
      ' limVermelhoVazao=' + r.curva.limiarVermelhoVazao);
  }
  if (r.evento) console.log('evento:', r.evento.nivel, 'desde', r.evento.desde,
    '| duracaoMs=' + r.evento.duracaoMs, '| vazaoPico=' + r.evento.vazaoPico);
}

(async () => {
  console.log('Roteiro de simulacao contra', base);

  // ---- 1) 3 dias de consumo normal (no servidor simulado cada "dia" pode ser
  //        alimentado pelo proprio endpoint de leitura com total crescente;
  //        o diario-sim.js e preenchido pelo POST /api/sim/dia)
  const dias = [
    { dia: '2026-12-01', litros: 10 },
    { dia: '2026-12-02', litros: 12 },
    { dia: '2026-12-03', litros: 11 },
  ];
  for (const d of dias) {
    await post('/api/sim/dia', d);
  }
  let r = await get('/api/alarme');
  imprime('apos 3 dias de aprendizado', r);
  if (!r.curva.pronta) { console.log('FALHA: curva nao ficou pronta'); return; }

  // ---- 2) pico: 1 leitura com vazao 20 L/min -> amarelo (vazao >= 4x pico)
  await amostra(20, 1000);
  r = await get('/api/alarme');
  imprime('pico isolado (amarelo)', r);
  if (r.nivel !== 'amarelo') console.log('ATENCAO: esperava amarelo');

  // ---- 3) vazao sustentada (vermelho)
  //   criterio: vazao >= 4x pico de vazao (limiarVazaoRomp = 4 L/min) por
  //   >= 60% da janela de rompimento (2 min -> 72 s) E litros na janela
  //   >= max(minLitros, picoDiario * (limiarVermelhoDia - 1)) = 12 * 4 = 48 L.
  //   Simulamos 60 L/min por ~3 min (dando tempo de acumular os 48 L).
  let total = 1000;
  let t0 = Date.now();
  for (let i = 0; i < 120; i++) {
    total += 60 * (2 / 60);   // 60 L/min por amostra de 2 s
    await amostra(60, total);
    await sleep(2000);
    if (i % 15 === 0 || i === 119) {
      r = await get('/api/alarme');
      console.log('   t+' + Math.round((Date.now() - t0) / 1000) + 's ->', r.nivel, r.motivo);
      if (r.nivel === 'vermelho') break;
    }
  }
  r = await get('/api/alarme');
  imprime('vazao alta sustentada (vermelho)', r);
  if (r.nivel !== 'vermelho') console.log('ATENCAO: esperava vermelho');

  // ---- 4) retorno ao normal
  await sleep(3000);
  await amostra(0, total + 0.001);
  r = await get('/api/alarme');
  imprime('retorno ao normal', r);
})();
