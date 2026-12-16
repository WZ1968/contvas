// ============================================================
//  ALARME DE VAZAO ANORMAL / PROVAVEL ROMPIMENTO DE TUBULACAO
//  ------------------------------------------------------------
//  Tres estados:
//   - verde    : consumo dentro da curva historica
//   - amarelo  : pico fora da curva normal (dia/semana), mas ainda
//                plausivel (uso pontual, lavagem, visitas)
//   - vermelho : vazao muito acima de TODAS as curvas por muito
//                tempo -> provavel rompimento de duto/tubulacao
//
//  Aprendizado: acumula dias com consumo (diario.json). Só sai do
//  estado "aprendendo" quando houver >= MIN_DIAS dias validos.
//  A curva e recalculada a cada novo dia concluido.
// ============================================================

const DEFAULTS = {
  MIN_DIAS_APRENDIZADO: 7,      // dias com consumo p/ considerar "normal estabelecido"
  JANELA_CURVA_DIAS: 14,        // usa os ultimos N dias validos na curva
  LIMIAR_AMARELO: 1.6,          // x pico diario normal
  LIMIAR_VERMELHO_DIA: 5.0,     // x pico diario normal
  LIMIAR_VERMELHO_VAZAO: 4.0,   // x pico de vazao (L/min) observado
  JANELA_ROMPIMENTO_MS: 2 * 60 * 60 * 1000,  // 2 h
  JANELA_ROMPIMENTO_MIN: 0,     // se >0, sobrescreve a janela (simulacao em minutos)
  MIN_PICO_VAZAO_LPM: 2.0,      // vazao minima para considerar "pico"
  LITROS_MINIMOS_ROMPIMENTO: 30,// litros minimos alem da curva na janela
};

function num(v, def) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : def;
}

function criarAlarme(opts = {}) {
  const cfg = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) {
    if (k === 'JANELA_ROMPIMENTO_MIN') continue;
    if (opts[k] !== undefined) cfg[k] = num(opts[k], DEFAULTS[k]);
  }
  // Janela de rompimento: aceita minutos (simulacao) ou ms (normal)
  if (Number(opts.JANELA_ROMPIMENTO_MIN) > 0) {
    cfg.JANELA_ROMPIMENTO_MS = Number(opts.JANELA_ROMPIMENTO_MIN) * 60 * 1000;
  }

  // curva = { pronta, dias, picoDiario, picoVazao, mediaDiaria, atualizadaEm }
  const curva = {
    pronta: false,
    dias: 0,
    picoDiario: 0,
    picoVazao: 0,
    mediaDiaria: 0,
    atualizadaEm: null,
  };

  // estado de evento em andamento
  let evento = null;         // { nivel, desde, litrosExcesso, vazaoPico, atualizadoEm, motivo }
  let ultimoAlerta = null;   // snapshot do ultimo alerta (para o app/hardware)
  const historicoEventos = []; // ultimos eventos (para diagnostico/UI)

  // amostras curtas de vazao para detectar "sustentado"
  const janelaVazao = [];    // { t, lpm, litros }
  let litrosJanela = 0;
  let ultimaAmostraT = null;

  function resetJanela(t) {
    janelaVazao.length = 0;
    litrosJanela = 0;
    ultimaAmostraT = t;
  }

  function podarJanela(agora) {
    const corte = agora - cfg.JANELA_ROMPIMENTO_MS;
    while (janelaVazao.length && janelaVazao[0].t < corte) {
      const p = janelaVazao.shift();
      litrosJanela -= p.litros;
      if (litrosJanela < 0) litrosJanela = 0;
    }
  }

  // Recalcula a curva a partir do diario { 'YYYY-MM-DD': { litros } }
  // e do historico de pontos [{ t, vazao }] para pico de vazao.
  function recalcularCurva(diario, historico) {
    const dias = [];
    if (diario && typeof diario === 'object') {
      for (const [dia, d] of Object.entries(diario)) {
        const l = Number(d && d.litros);
        // ignora dias sem leitura ou praticamente zerados
        if (Number.isFinite(l) && l > 0.5) dias.push({ dia, litros: l });
      }
    }
    dias.sort((a, b) => (a.dia < b.dia ? -1 : 1));

    // ultimos N dias
    const ult = dias.slice(-cfg.JANELA_CURVA_DIAS);
    if (ult.length > 0) {
      const vals = ult.map((x) => x.litros);
      const soma = vals.reduce((a, b) => a + b, 0);
      curva.mediaDiaria = soma / vals.length;
      curva.picoDiario = Math.max(...vals);
    } else {
      curva.mediaDiaria = 0;
      curva.picoDiario = 0;
    }

    // pico de vazao instantanea observado (ultimos pontos disponiveis)
    let picoV = 0;
    if (Array.isArray(historico)) {
      const corte = Date.now() - 7 * 24 * 60 * 60 * 1000;
      for (const p of historico) {
        if (p && p.t >= corte && Number.isFinite(Number(p.vazao))) {
          const v = Number(p.vazao);
          if (v > picoV) picoV = v;
        }
      }
    }
    // nunca deixa picoVazao cair para 0 se ja havia valor conhecido
    curva.picoVazao = Math.max(picoV, curva.picoVazao || 0);

    curva.dias = ult.length;
    curva.pronta = ult.length >= cfg.MIN_DIAS_APRENDIZADO;
    curva.atualizadaEm = new Date().toISOString();
    return curva;
  }

  // Processa uma amostra { t, vazao (L/min), total (L) }
  // e retorna o estado atual do alarme.
  function processar(amostra) {
    const t = Number(amostra.t) || Date.now();
    const lpm = Math.max(0, Number(amostra.vazao) || 0);
    const total = Number.isFinite(Number(amostra.total)) ? Number(amostra.total) : null;

    if (ultimaAmostraT === null) ultimaAmostraT = t;

    // estima litros da amostra pelo delta do contador (se houver) ou vazao
    let litros = 0;
    if (total !== null && processar._ultimoTotal !== undefined && total >= processar._ultimoTotal) {
      litros = total - processar._ultimoTotal;
    } else if (lpm > 0) {
      const dtMin = Math.min(Math.max((t - ultimaAmostraT) / 60000, 0), 1); // no max 1 min
      litros = lpm * dtMin;
    }
    if (total !== null) processar._ultimoTotal = total;
    ultimaAmostraT = t;

    janelaVazao.push({ t, lpm, litros });
    litrosJanela += litros;
    podarJanela(t);

    // ---- sem curva estabelecida: apenas aprende ----
    if (!curva.pronta) {
      evento = null;
      return estadoAtual('verde', t, 'aprendendo');
    }

    const picoDiario = curva.picoDiario;           // L/dia
    const picoVazao = Math.max(curva.picoVazao || 0, cfg.MIN_PICO_VAZAO_LPM);

    // vazao sustentada: precisa estar acima do limiar por algum tempo e
    // acumular litros muito acima do normal na janela
    const limiarVazaoRomp = picoVazao * cfg.LIMIAR_VERMELHO_VAZAO;
    const limiarLitrosRomp = Math.max(
      cfg.LITROS_MINIMOS_ROMPIMENTO,
      picoDiario * (cfg.LIMIAR_VERMELHO_DIA - 1)
    );

    // mede ha quanto tempo a vazao esta acima do limiar de rompimento,
    // comparando com a janela configurada (ex.: 2h) - assim funciona
    // mesmo quando o historico de pontos e menor que a janela.
    let sustenta = 0;
    for (let i = janelaVazao.length - 1; i >= 0; i--) {
      if (janelaVazao[i].lpm >= limiarVazaoRomp) sustenta++;
      else break;
    }
    const duracaoSustentaMs = sustenta > 0 && janelaVazao.length
      ? (t - janelaVazao[janelaVazao.length - sustenta].t)
      : 0;
    const fracaoJanela = sustenta > 0 && cfg.JANELA_ROMPIMENTO_MS > 0
      ? duracaoSustentaMs / cfg.JANELA_ROMPIMENTO_MS
      : 0;

    let nivel = 'verde';
    let motivo = 'normal';

    if (litrosJanela >= limiarLitrosRomp && fracaoJanela >= 0.6) {
      nivel = 'vermelho';
      motivo = 'vazao anormal sustentada - provavel rompimento';
    } else if (
      // pico diario: litros nas ultimas 24h ou desde o inicio do dia
      (amostra.r24 !== undefined && Number(amostra.r24) >= picoDiario * cfg.LIMIAR_AMARELO) ||
      (lpm >= limiarVazaoRomp)
    ) {
      nivel = 'amarelo';
      motivo = 'pico acima da curva normal';
    }

    if (nivel === 'verde') {
      evento = null;
    } else {
      if (!evento || evento.nivel !== nivel) {
        evento = {
          nivel,
          desde: t,
          litrosExcesso: 0,
          vazaoPico: lpm,
          atualizadoEm: t,
          motivo,
        };
        historicoEventos.unshift({
          nivel,
          desde: new Date(t).toISOString(),
          motivo,
        });
        if (historicoEventos.length > 20) historicoEventos.length = 20;
      }
      evento.atualizadoEm = t;
      evento.vazaoPico = Math.max(evento.vazaoPico || 0, lpm);
      evento.litrosExcesso += litros;
      evento.motivo = motivo;
      ultimoAlerta = {
        nivel,
        desde: new Date(evento.desde).toISOString(),
        vazaoPico: Number(evento.vazaoPico.toFixed(3)),
        litrosExcesso: Number(evento.litrosExcesso.toFixed(2)),
        motivo,
        geradoEm: new Date(t).toISOString(),
      };
    }

    return estadoAtual(nivel, t, motivo);
  }

  // Reinicia o evento (ex.: apos confirmacao/atendimento no dashboard)
  function reconhecer() {
    evento = null;
    resetJanela(Date.now());
    return estadoAtual('verde', Date.now(), 'reconhecido');
  }

  function estadoAtual(nivel, t, motivo) {
    return {
      nivel,
      motivo,
      curva: {
        pronta: curva.pronta,
        dias: curva.dias,
        diasNecessarios: cfg.MIN_DIAS_APRENDIZADO,
        picoDiario: Number(curva.picoDiario.toFixed(2)),
        picoVazao: Number((curva.picoVazao || 0).toFixed(3)),
        mediaDiaria: Number(curva.mediaDiaria.toFixed(2)),
        limiarAmareloDiario: Number((curva.picoDiario * cfg.LIMIAR_AMARELO).toFixed(2)),
        limiarVermelhoDiario: Number((curva.picoDiario * cfg.LIMIAR_VERMELHO_DIA).toFixed(2)),
        limiarVermelhoVazao: Number(
          (Math.max(curva.picoVazao || 0, cfg.MIN_PICO_VAZAO_LPM) * cfg.LIMIAR_VERMELHO_VAZAO).toFixed(3)
        ),
        atualizadaEm: curva.atualizadaEm,
      },
      evento: evento
        ? {
            nivel: evento.nivel,
            desde: new Date(evento.desde).toISOString(),
            desdeMs: evento.desde,
            duracaoMs: Math.max(0, t - evento.desde),
            vazaoPico: Number(evento.vazaoPico.toFixed(3)),
            litrosExcesso: Number(evento.litrosExcesso.toFixed(2)),
            motivo: evento.motivo,
          }
        : null,
      ultimoAlerta,
      historicoEventos,
      config: { ...cfg },
      janela: {
        duracaoMs: janelaVazao.length ? t - janelaVazao[0].t : 0,
        litros: Number(litrosJanela.toFixed(2)),
      },
      atualizadoEm: new Date(t).toISOString(),
    };
  }

  return { processar, recalcularCurva, reconhecer, estadoAtual, cfg };
}

module.exports = { criarAlarme, DEFAULTS };
