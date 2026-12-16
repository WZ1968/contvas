// ============================================================
//  SIMULACAO DO ALARME DE VAZAO ANORMAL / ROMPIMENTO
//  ------------------------------------------------------------
//  Sobe um servidor isolado (porta 8090) com os MESMOS arquivos
//  public/ e o mesmo modulo alarme.js, mas com parametros curtos:
//    - aprendizado: 3 "dias" (cada dia = 10 s no acelerador)
//    - janela de rompimento: 2 minutos
//  Nao toca no diario real, nao publica MQTT no ESP real.
//  Uso: node simulacao/alarme-sim.js
//  Depois abra http://localhost:8090 e rode o roteiro abaixo no
//  terminal: node simulacao/roteiro.js
// ============================================================

process.env.PORT = process.env.SIM_PORT || 8090;
process.env.SIM = '1';
process.env.HTTPS_PORT = 0;                     // sem HTTPS na simulacao
process.env.MQTT_HOST = 'localhost';            // nao conecta no broker real
process.env.MQTT_PORT = 9;                      // porta invalida -> offline
process.env.HIST_FILE = __dirname + '/historico-sim.json';
process.env.DIARIO_FILE = __dirname + '/diario-sim.json';
process.env.ALARME_MIN_DIAS = '3';
process.env.ALARME_JANELA_MIN = '2';            // janela de rompimento = 2 minutos
process.env.ALARME_MIN_LITROS = '2';            // 2 L na janela
process.env.ALARME_LIMIAR_AMARELO = '1.6';
process.env.ALARME_LIMIAR_VERMELHO_VAZAO = '4';
process.env.ALARME_MIN_PICO_LPM = '1';

// limpa os arquivos da simulacao a cada inicio
const fs = require('fs');
try { fs.unlinkSync(process.env.HIST_FILE); } catch (e) {}
try { fs.unlinkSync(process.env.DIARIO_FILE); } catch (e) {}

// sobrescreve o modulo alarme para aceitar janela em minutos via env
require('../server');
console.log('[SIM] Servidor de simulacao na porta', process.env.PORT);
console.log('[SIM] aprendizado=3 dias | janela rompimento=2 min | min litros=2 L');
