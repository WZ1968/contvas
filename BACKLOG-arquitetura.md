# CONTROL_VAS — Backlog de arquitetura e evolução

Registrado em: 2026-12-17
Objetivo: consolidar as questões levantadas sobre (a) físico (nível de caixa d'água,
motobombas), (b) multi-cliente (site por cliente), (c) alertas físico+virtual,
(d) monitoramento dos sites, (e) agente de observabilidade + auto-recuperação.

Estado atual (para referência):
- Firmware ESP32-C6 (`src/`, `include/config.h`): sensor de fluxo HALL (hidrômetro),
  AHT20/BMP280 (temp/umid/pressão), OLED, 3 LEDs + buzzer, WiFi (WiFiManager),
  NTP, MQTT (`contvas/hidrometro/...`), `DISPOSITIVO_ID`.
- `alarme.cpp`: LEDs e buzzer locais (verde/amarelo/vermelho) aplicados via MQTT.
- App Node (`server.js`): ponte MQTT→HTTP; alarme de vazão anormal (`alarme.js`) com
  curva de aprendizado em 7 dias; endpoints `/api/estado`, `/api/alarme`,
  `/api/historico`, `/api/consumo/dias`, `/api/consumo/horas`,
  `/api/relatorio/*` (PDF via print + CSV); PWA em `public/`.
- Deploy: Easypanel (projeto `curso`, app `control-vas`), HTTPS Let's Encrypt OK.

======================================================================
## 1. FÍSICO — Monitoramento de nível de caixa d'água
======================================================================
Pergunta: como monitorar o nível da caixa d'água (cisterna e caixa superior)?

Opções de sensor (ordem de simplicidade × custo):
1. **Boia de contato (float switch)** — barato, só detecta alto/baixo (sem nível
   contínuo). Bom para "caixa cheia"/"caixa vazia".
2. **Sensor ultrassônico JSN-SR04T / HC-SR04** — sem contato (não suja), mede
   distância até a superfície → nível em %. JSN-SR04T é à prova d'água (ideal para
   caixa d'água; HC-SR04 tem o transdutor exposto, só para uso interno/seco).
3. **Sensor de pressão hidrostática (transdutor 4–20 mA ou I2C)** — preciso, mede
   pela coluna d'água, usado em cisterna profunda. Mais caro.
4. **Sensor capacitivo de nível** — simples, contínuo, mas exige calibração.

Recomendação inicial: **JSN-SR04T** (proteção contra respingos, mede em cm → %),
com calibração pelo app (altura vazia/cheia) e alarmes de mínimo/máximo.

Como viver no firmware/arquitetura atual:
- Novo módulo `nivel.cpp/h` lendo o sensor (ex.: GPIO trigger/echo) e publicando
  `contvas/<site>/<dispositivo>/nivel` (ex.: `{ "nivelPct": 73, "distCm": 48 }`).
- Alarme de nível: **mínimo** (caixa vazia → risco de bomba secar) e **máximo**
  (transbordamento). Níveis 🟢/🟡/🔴 também no OLED/LEDs ou no próprio app.
- Calibração e limiares configuráveis no app (por dispositivo/site), não fixos no código.

======================================================================
## 2. FÍSICO — Monitoramento de motobombas (caixa d'água e cisterna)
======================================================================
Pergunta: como saber se a motobomba está ligada, protegida e funcionando?

O que medir:
- **Estado ligada/desligada** (contato do relé/boia ou sensor de corrente).
- **Corrente (A)** — melhor indicador de saúde: sem corrente = não ligou / disjuntor;
  corrente muito acima = bomba travando / seca; abaixo = perda de rendimento.
  → sensor de corrente não invasivo (SCT-013 / similar) + módulo de leitura.
- **Tempo de funcionamento** (horas ligada) e **ciclos de partida** (desgaste).
- **Proteção de bomba seca**: interromper a bomba quando o nível da cisterna
  cair abaixo do mínimo (relé + lógica no ESP32; nunca depender só da nuvem).
- **Estopado/emergência** e comando manual/remoto (liga/desliga) pelo app.

Como fica na arquitetura:
- Publicar `bomba/estado` (ligada/desligada), `bomba/corrente`, `bomba/horas`,
  `bomba/protecao` via MQTT.
- O comando remoto (ligar/desligar) entra por `POST /api/comando` → MQTT, com
  **intertravamento local**: o firmware sempre respeita mínimos de nível e falhas
  (se o broker/nuvem cair, a proteção local continua valendo).
- Alarmes: bomba não ligou, bomba seca/travada (corrente fora da faixa),
  cisterna vazia, caixa não enche após X minutos de bomba ligada (indício de
  bomba avariada ou vazamento no recalque).

======================================================================
## 3. SOFTWARE — Site por cliente (multi-tenant)
======================================================================
Pergunta: como implementar um site para cada cliente?

Modelo recomendado (multi-tenant):
- **Um servidor (instância) do app, N clientes no banco** — cada cliente
  `clienteId` + seus `dispositivos`, `sites` (endereço), `usuarios`, `limiares`
  e `dados`. Muito mais barato/simples que um container por cliente.
- **Identidade do dispositivo**: hoje `MQTT_TOPIC_BASE` é fixo
  (`contvas/hidrometro`) e `DISPOSITIVO_ID` = "principal". Evoluir para
  `contvas/<cliente>/<dispositivo>/...` (ex.: `contvas/empresaX/bomba1/dados`),
  com o tenant resolvido pelo tópico e por uma tabela de dispositivos.
- **Isolamento**: toda query filtra por `clienteId` (e/ou owner); tokens/JWT com
  claim do cliente; sem acesso cruzado entre clientes.
- **Banco**: migrar de JSON local (`diario.json`, `historico.json`) para banco
  relacional (SQLite/Postgres) com tabelas `clientes`, `dispositivos`,
  `sites`, `leituras`, `alertas`, `limiares`. (Hoje é JSON em disco — não escala
  para vários clientes nem para hospedagem efêmera.)
- **Subdomínio/URL por cliente**: opções (a) `clienteX.controlvas.xxx` via DNS
  curinga + Traefik; (b) `controlvas.xxx/clienteX` (path); (c) app único com
  login e seleção do cliente. Sugestão: próximo passo = **(c) login + cliente
  ativo** (menos infra) e, se necessário, subdomínio depois.
- **Onboarding**: cadastro do cliente, site(s), dispositivos (MAC/ID), limiares,
  usuários; provisionamento do ESP apontando para o tópico do tenant.
- **PWA**: hoje é um PWA único; no multi-tenant ele passa a carregar os dados do
  cliente logado (não muda a estrutura do app, muda de onde vêm os dados).

======================================================================
## 4. SOFTWARE — Como funcionam os alertas (amarelo = excesso; vermelho = vazamento)
======================================================================
Já existe no backend (`alarme.js` + `/api/alarme`) o cálculo verde/amarelo/vermelho
para **vazão** (excesso/rompimento). Precisa estender para:
- Nível (caixa/cisterna) e motobomba (conforme itens 1 e 2).
- **Limiares por cliente/dispositivo** (configuráveis no app, não fixos).

Fluxo do alerta (físico + virtual):
1. Dispositivo publica leituras via MQTT (frequência curta, ex.: 10 s) e o
   **estado local** dos alarmes.
2. Backend processa (`alarme.js`), classifica 🟢/🟡/🔴 e grava evento/histórico.
3. **Virtual**: `GET /api/alarme` (polling 2 s no app), notificação push do PWA
   (Web Push) + e-mail/WhatsApp/Telegram (canal a definir) no 🟡 e 🔴, com
   "reconhecer" (`POST /api/alarme/reconhecer`) já existente.
4. **Físico**: backend publica o nível no tópico de alarme MQTT;
   o firmware (`alarme.cpp`) aciona LEDs/buzzer — **já implementado** para a
   régua verde/amarelo/vermelho; falta estender para nível/bomba e
   replicação entre dispositivos (`alarme/rep` já previsto no `config.h`).
5. **Regras**: 🟡 amarelo = excesso/sinal de atenção (pico fora da curva ou
   nível fora do normal); 🔴 vermelho = vazamento/risco (vazão sustentada
   acima do limite, ou nível mínimo/máximo crítico, ou bomba seca).
   Histerese e tempo mínimo de permanência para evitar "pisca-pisca" de alertas.
6. **Escalonamento**: se 🔴 não reconhecido em N min → repetir/avisar mais gente;
   registrar quem reconheceu e quando (auditoria).

======================================================================
## 5. SOFTWARE — Monitorar o bom funcionamento dos sites
======================================================================
O que verificar (sintomas de falha):
- **Dispositivo offline**: sem MQTT/última leitura há > X min → alerta "ESP
  desconectado" (já existe `ultimaMensagem` no estado, falta o watchdog).
- **Leitura parada/anômala**: sensor travado (valor constante), leituras fora de
  faixa física, pulsos impossíveis.
- **Broker**: conexão MQTT do servidor (subir/descer), fila, mensagens.
- **Backend**: processo vivo (`/health`), latência, erros HTTP, uso de CPU/memória/disco.
- **Certificado HTTPS**: dias restantes até expirar (hoje: 17/03/2027) → aviso com
  antecedência (ex.: 15 dias).
- **Domínio/DNS**: resolve? aponta para o IP certo? HTTP 200?
- **Banco**: conexão, tamanho, backup concluído.
- **Modelo/alarme**: execução periódica da curva de aprendizado (a cada 10 min)
  rodando sem erro.

Mecanismo:
- Endpoint `/health` (liveness) e `/ready` (readiness) no `server.js`.
- **Uptime check externo** (Uptime Kuma / Better Stack / etc.) batendo no
  domínio de cada cliente + TLS.
- **Watchdog MQTT interno**: timer que marca dispositivo como offline e dispara alerta.
- Painel de **status dos sites** (lista de clientes × dispositivos × último
  contato × cert × uptime).

======================================================================
## 6. Agente de observabilidade + auto-recuperação (mini SRE/DevOps)
======================================================================
Pergunta: criar robôs/agentes? Sugestão: agente de observabilidade que vigia
toda a cadeia: dispositivos → broker → banco → modelo de ML → dashboard.

Sugestão aceita e desenhada como **agente "SRE" leve** (pode começar como um
processo Node/Python separado, rodando em cron/loop no mesmo host):

Cadeia monitorada e checks:
1. **Dispositivos**: heartbeat MQTT por dispositivo; timeout → offline.
2. **Broker**: conectividade e reconexão do servidor; mensagens recebidas/seg.
3. **Backend/API**: `GET /health`, latência, taxa de erro 5xx.
4. **Banco**: conexão, escrita recente (`diario.json`/DB atualizado), backup.
5. **Modelo/alarme (ML/curva)**: último cálculo recente, sem exceção, curva
   pronta (≥ 7 dias), coerência do resultado.
6. **Dashboard/PWA**: resposta 200, TLS válido, cert > N dias, DNS OK.
7. **Infra**: CPU/memória/disco do host e containers (Easypanel).

Ciclo do agente: **coletar → avaliar (regras) → alertar → agir (auto-recuperação)**.

Auto-recuperação (ações automáticas, com limite e registro):
- Serviço/processo caído → reiniciar container/processo (Easypanel API / `docker restart`).
- Broker sem conexão → reconectar (backoff exponencial) e reiniciar o serviço MQTT.
- Dispositivo offline → não "reinicia à força"; marca offline e avisa o cliente;
  (opcional) comando MQTT de reboot/reconectar, com confirmação de volta.
- Certificado perto de expirar → tentar forçar renovação (Traefik/ACME) e avisar.
- Disco cheio → limpar logs antigos/rotacionar; banco grande → avisar.
- **Guardrails**: não reiniciar mais de X vezes em Y minutos (evitar loop);
  tudo registrado (quem/o quê/quando); escalonar para humano se falhar.

Como implementar (MVP incremental):
- Fase 1: script de **checks + alertas** (sem ação), rodando a cada 1–2 min,
  enviando aviso por Telegram/e-mail; log em `observabilidade.log`.
- Fase 2: **health endpoints** e watchdog de dispositivos no `server.js`.
- Fase 3: **ações de auto-recuperação** (restart de serviço, reconexão MQTT),
  com guardrails e registro.
- Fase 4: **painel de status** (serviços, dispositivos, cert, última leitura).

Stack barata para começar: **Uptime Kuma** (uptime + cert + alertas Telegram/
e-mail, auto-hospedado) + **script próprio** para a parte MQTT/banco/modelo
(que o Uptime Kuma não enxerga). Depois, evoluir o script para o agente SRE.

======================================================================
## 7. Ferramentas agregadas — n8n, WhatsApp, observabilidade (integração)
======================================================================
Objetivo: usar ferramentas prontas (n8n + agregadores de WhatsApp/Telegram/e-mail)
como **orquestrador de notificações**, sem acoplar o canal ao `server.js`.

Arquitetura:
```
ESP32 ─MQTT→ broker → server.js (alarme 🟢🟡🔴)
                          ├─ webhook POST → n8n → WhatsApp / Telegram / e-mail / SMS
                          └─ app PWA (push)
Agente SRE ─ checks ─────┘
```
- Ponto de integração: quando o alarme **muda de nível** (verde→amarelo→vermelho
  e vice-versa), o backend faz `POST` (webhook) para o n8n com payload:
  `{ cliente, dispositivo, nivel, motivo, vazaoLpm, quando }`.
- O n8n recebe, formata e distribui por nível (ex.: 🟡 só no app; 🔴 WhatsApp
  do responsável + escalonamento).
- O `server.js` só conhece uma URL de webhook (configurável); trocar o canal ou
  o n8n não exige mudar o app.
- **Idempotência/cooldown**: notificar só em mudança de nível (ou reenvio após N
  min, uma vez); cooldown por dispositivo; `reconhecer` silencia o canal externo
  até o próximo 🟡/🔴; escalonamento se 🔴 não reconhecido em X min.

WhatsApp (agregadores):
- **Cloud API oficial da Meta** (grátis até volume; número WhatsApp Business;
  nó oficial no n8n) — mais estável/sustentável/escalável multi-cliente.
- **Agregadores/parceiros**: **Evolution API** (open-source, self-hosted, popular
  no Brasil, webhook fácil) ou **Z-API** (SaaS) — rápido de subir, custo mensal.
- **Bridge não oficial** (whatsapp-web.js etc.) — NÃO recomendado em produção
  (risco de banimento do número).
- **Telegram** é grátis e trivial (bom para o time técnico enquanto o WhatsApp
  não sobe). **SMS** (Twilio/Zenvia) como fallback de 🔴.

Outras ferramentas agregadas para o projeto:
- **Uptime Kuma** (self-hosted): monitor HTTP/TLS/DNS/端口 + alertas → cobre
  monitoramento dos sites (itens 5 e 6).
- **Grafana + Prometheus** ou **Beszel / Netdata**: métricas CPU/memória/disco
  e containers do Easypanel.
- **Loki/Grafana** ou logs simples: centralização de logs.
- **Fila/retry**: Redis/BullMQ ou RabbitMQ para não perder/duplicar notificação.
- **Segurança do MQTT**: trocar `broker.hivemq.com` (público, sem auth!) por
  **Mosquitto self-hosted com usuário/senha + TLS** antes de multi-cliente —
  hoje qualquer um que saiba o tópico pode publicar/ler dados.

Sugestão de empilhamento (barato → maduro):
1. n8n + Telegram (e-mail) para alertas imediatos (custo zero/baixo).
2. Evolution API (WhatsApp) atrás do n8n.
3. Uptime Kuma + `/health` para disponibilidade/TLS.
4. Mosquitto próprio com auth/TLS.
5. Cloud API oficial da Meta quando houver vários clientes pagantes.
6. Grafana/Prometheus (métricas) e fila (Redis/BullMQ) conforme o volume.

======================================================================
## 8. Dashboards — cliente (produto) × interno (técnico)
======================================================================
Decisão: **separar dois dashboards**:
- **Cliente** = PWA atual (`public/`) + **ECharts** — cara de produto: login,
  branding do cliente, permissões, gráficos live (consumo, nível, bomba,
  alertas). Simples, 1 card de status + 1 gráfico grande + lista de alertas.
- **Interno (você/técnicos)** = **Grafana** + **Prometheus** (+ Uptime Kuma) —
  saúde de todos os sistemas, nunca mostrado ao cliente.

Avaliação das opções levantadas:
| Ferramenta | Veredito | Motivo |
|---|---|---|
| ThingsBoard | ❌ dispensar | Plataforma IoT monolítica (Postgres + MQTT próprio + modelo próprio); reescreveria o que já existe e brigaria com `server.js`/ESP. |
| Node-RED | ❌ dispensar (ou só em lugar do n8n) | Orquestração visual de fluxos, não é vitrine de cliente; `alarme.js` já cobre a regra. |
| ECharts | ✅ **adotar no cliente** | Visual mais forte (gradiente, área, médias móveis, tempo real), Apache 2.0, 1 script JS, integra ao PWA atual. |
| ApexCharts | ✅ alternativa | MIT, visual bom, API simples; empata em simplicidade, perde p/ ECharts em mapas/recursos. |
| Recharts (React) | ❌ não | Exigiria migrar o PWA para React só pelos gráficos. |
| Grafana | ✅ só interno | "Olho de dentro" — CPU/mem/disco/MQTT/uptime/TLS/banco. |

Arquitetura:
```
CLIENTE: PWA (public/) + ECharts → /api/*
ESP32 ─MQTT→ broker → server.js ─┤→ webhook → n8n → WhatsApp/Telegram/e-mail
INTERNO: Grafana + Prometheus + Uptime Kuma  (não exposto ao cliente)
```
- Apoio: expor `/metrics` no `server.js` (Prometheus) para o Grafana interno.
- Esforço: ECharts no PWA ≈ baixo/médio (1–2 dias, reutiliza endpoints
  `/api/consumo/*` e `/api/alarme`); branding/login/permissões = multi-tenant
  (item 3), maior esforço e independente da lib de gráfico; Grafana interno ≈
  baixo/médio.

======================================================================
## Priorização sugerida (ordem prática)
======================================================================
1. Health endpoints + watchdog de dispositivo offline + alerta (rápido, alto valor).
2. Uptime Kuma monitorando o domínio (HTTP + TLS) e alertando.
3. Multi-tenant mínimo: login + `clienteId` no banco (migrar JSON → SQLite/Postgres).
4. Sensores físicos: nível (JSN-SR04T) e motobomba (corrente/estado) no firmware.
5. Limiares por cliente/dispositivo + alerta 🟡/🔴 estendido a nível/bomba.
6. Agente SRE com auto-recuperação + painel de status.
7. Push PWA / canais externos (e-mail/WhatsApp/Telegram) para alertas.

## Decisões em aberto (precisam do dono)
- Qual canal de alerta externo? (Telegram, WhatsApp, e-mail, SMS)
- Um servidor único multi-tenant ou uma instância/container por cliente?
- Tipo de sensor de nível (boia vs ultrassônico vs pressão) e de corrente da bomba.
- Quem são os clientes e quantos dispositivos/sites por cliente (dimensionamento).
