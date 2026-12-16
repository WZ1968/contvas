# CONTROL_VAS — progresso do trabalho

Última atualização: 2026-12-16

## Estado atual
- App: Node + Express em `app/server.js`, PWA em `app/public/` (`index.html`, `sw.js`).
- Servidor rodando em `http://localhost:8080` (reiniciar após mudanças no `server.js`).
- Dados persistidos em `app/diario.json` e `app/porHora` (memória do servidor).
- Service worker: `contvas-v5` (mudou em 2026-12-16; unregister + delete caches ao testar).

## O que já foi feito

### 1. Relatório semanal exportável (PDF + CSV)
- `server.js`
  - `montarRelatorioSemana(semanaStr)` — helper que monta o relatório completo:
    dias da semana (seg→dom), total, média/dia, maior dia, 24 horas somadas e pico.
  - `GET /api/relatorio/completo?semana=YYYY-MM-DD` → JSON completo (inclui `geradoEm`).
  - `GET /api/relatorio/csv?semana=YYYY-MM-DD` → download CSV (BOM UTF-8, vírgula decimal,
    `Content-Disposition: attachment; filename="relatorio_semanal_<inicio>.csv"`).
- `public/index.html`
  - Botões no card "Relatório semanal": **📄 Baixar PDF** e **📊 Baixar CSV**.
  - `baixarPdf()`: abre janela com HTML formatado para impressão A4 (cards de resumo,
    tabela por dia com barras, 24 barras horárias com pico destacado) e chama `window.print()`
    → usuário escolhe "Salvar como PDF".
  - `baixarCsv()`: redireciona para `/api/relatorio/csv?semana=<inicio>`.
  - Estilos: `.btns-rel`, `.btn-pdf` (gradiente laranja→vermelho, texto branco),
    `.btn-csv` (gradiente verde, texto verde-escuro), hover/active com `filter: brightness()`.

### 2. Correção de incidente
- Um edit colidiu e quebrou o card do resumo (sumiu "Maior dia" e duplicou botões).
  Corrigido: o card voltou a ter Total da semana / Média por dia / Maior dia e botões únicos.

### 3. Alarme de vazão anormal / provável rompimento
- `alarme.js`: detector com curva de aprendizado (7 dias, janela de 14 dias),
  estados 🟢 verde / 🟡 amarelo / 🔴 vermelho, janela de rompimento de 2 h,
  critérios de vazão sustentada (≥ 4× pico de vazão por ≥ 60% da janela) e
  excesso de litros (≥ `max(minLitros, picoDiario × (limiarVermelhoDia − 1))`).
- `server.js`: integração + `GET /api/alarme`, recálculo da curva a cada 10 min,
  publicação do alarme via MQTT (`publicarAlarme`).
- `public/index.html`: luzes/indicadores, alerta sonoro e curva de aprendizado.

### 4. Simulação em minutos (validação do alarme)
- `app/simulacao/` — ambiente isolado na porta **8090** (`SIM=1`), com
  `ALARME_MIN_DIAS=3`, `ALARME_JANELA_MIN=2`, arquivos `*-sim.json` próprios e
  MQTT desligado; não toca nos dados reais.
  - `alarme-sim.js`: bootstrap do servidor de simulação.
  - `roteiro.js`: injeta 3 "dias" e testa pico (amarelo) + vazão sustentada (vermelho).
  - `README.md`: documentação da simulação, critérios e resultado.
- `server.js`: aceita `ALARME_JANELA_MIN`; com `SIM=1` expõe
  `POST /api/sim/dia`, `/api/sim/leitura` e `/api/sim/reset`.
- Resultado (2026-12-16): 🟢 aprendizado → 🟡 pico → 🔴 rompimento em ~93 s →
  🟡 resíduo da janela → 🟢. Servidor real segue na regra de **7 dias / 2 h**.

## Pendências / próximos passos
- Firmware ESP32: LEDs/sirene e replicação do alerta via MQTT.

## Como retomar
1. `cd "C:\Users\wfern\OneDrive\Área de Trabalho\CONT.VAS\app"`
2. Testar sintaxe: `node --check server.js`
3. Reiniciar servidor na porta 8080 (matar PID que escuta 8080 e `Start-Process node server.js`).
4. No navegador: unregister service workers + apagar caches, depois reload.
