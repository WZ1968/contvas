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

### 5. Deploy / HTTPS do app — ✅ RESOLVIDO (2026-12-17)
- Infra: Easypanel em `https://easypanel.wzincendio.com.br` (projeto `curso`, app `control-vas`).
- Domínio custom `controlvas.wzincendio.com.br` → DNS A `143.95.160.73` (OK).
- **Certificado Let's Encrypt emitido** (CN `YR1`), emitido para `controlvas.wzincendio.com.br`,
  válido até **17/03/2027**; cadeia validada (`secure: true`, sem erros de TLS).
- `https://controlvas.wzincendio.com.br/` → **200** (app `CONTROL_VAS`, ~34 KB HTML);
  `/api/alarme` → **200** (JSON, nível `verde`, "aprendendo" — curva de 7 dias).
- Porta 80 → `301` para HTTPS (normal).
- `/ .well-known/acme-challenge/probe` → 404 é normal fora do momento da emissão (renovação automática).
- Histórico do bloqueio (diagnóstico e tentativas) em `DEPLOY-https.md`.

### 6. Fundação Docker — stack completa com restart automático (2026-12-17)
- `docker-compose.yml` (raiz de `app/`): serviços **`app`** (Node/Express, build
  local) + **`mosquitto`** (broker MQTT próprio, `eclipse-mosquitto:2`) +
  volumes `app-data` (`/data`, JSONs), `mqtt-data`, `mqtt-log`.
  Ambos com `restart: unless-stopped` → sobem sozinhos se cair ou o host reiniciar.
- `Dockerfile` endurecido: build multi-stage (deps → runtime), roda como usuário
  `node` (non-root), `HEALTHCHECK` em `/health`.
- `server.js`:
  - `GET /health` (liveness: `{ok, uptime, mqtt, broker}`) — usado pelo healthcheck.
  - `MQTT_USER`/`MQTT_PASS` (opcionais) na conexão do broker → suporta o
    Mosquitto com senha; sem essas vars continua no `broker.hivemq.com` como antes.
  - `fs.mkdirSync(DATA_DIR, {recursive:true})` ao iniciar (garante `/data`).
- `mqtt/`: `mosquitto.conf` (auth por `password_file`, persistência, logs),
  `gerar-senha.sh` (cria `mosquitto.passwd` via container), `mosquitto.passwd`
  (placeholder ignorado no git), `README.md`.
- `.env.example`, `.gitignore` (`.env`, `mqtt/mosquitto.passwd`),
  `DEPLOY-docker.md` (passo a passo, health, comandos).
- Obs.: o frontend (PWA) é servido pelo próprio Express (`public/`); não há
  serviço separado. O "banco" ainda é JSON no volume (SQLite/Postgres é o passo 3
  do backlog, não entrou nesta fundação).
- Validado localmente: `node --check server.js` OK; YAML sem tabs e com
  `app/mosquitto` + volumes + networks. Sem Docker no PC (não deu para
  `docker compose up` aqui).

## Pendências / próximos passos
- Firmware ESP32: LEDs/sirene e replicação do alerta via MQTT.
- Subir o compose no servidor (Easypanel) e conferir `/health` + `mqtt: true`.

## Como retomar
1. `cd "C:\Users\wfern\OneDrive\Área de Trabalho\CONT.VAS\app"`
2. Testar sintaxe: `node --check server.js`
3. Reiniciar servidor na porta 8080 (matar PID que escuta 8080 e `Start-Process node server.js`).
4. No navegador: unregister service workers + apagar caches, depois reload.
5. Checar HTTPS: `node -e "const tls=require('tls');const s=tls.connect({host:'143.95.160.73',servername:'controlvas.wzincendio.com.br',port:443,rejectUnauthorized:false},()=>{const c=s.getPeerCertificate();console.log(c.subject&&c.subject.CN,c.issuer&&c.issuer.O);s.end();});"` — deve mostrar `Let's Encrypt` (hoje mostra `Easypanel`).
