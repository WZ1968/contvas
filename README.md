# CONTROL_VAS - App web (PWA)

Aplicativo próprio do projeto para **visualizar e controlar** o hidrômetro ESP32.

- Página web responsiva em português (funciona no PC e no celular)
- Instalável como **app** no celular (PWA) — abre em tela cheia, com ícone próprio
- Atualiza sozinha a cada 2 segundos
- Comandos: **reconectar MQTT** e **trocar o WiFi** do ESP

## Como rodar

```powershell
cd app
npm install
npm start
```

Abra:
- No PC: http://localhost:8080
- No celular (mesma rede WiFi): http://<IP_DO_PC>:8080  (o IP aparece no console ao iniciar)

## Instalar como app (PWA)

- **Android (Chrome):** abra o endereço → menu → "Instalar app" / "Adicionar à tela inicial"
- **iPhone (Safari):** Compartilhar → "Adicionar à Tela de Início"

## Configuração (variáveis de ambiente)

| Variável          | Padrão                 |
|-------------------|------------------------|
| `PORT`            | `8080`                 |
| `MQTT_HOST`       | `broker.hivemq.com`    |
| `MQTT_PORT`       | `1883`                 |
| `MQTT_TOPIC_BASE` | `contvas/hidrometro`   |

## Como funciona

O servidor (`server.js`) é a ponte entre o broker MQTT e o navegador:

1. Conecta no broker uma única vez e assina `contvas/hidrometro/dados`
2. Guarda o último estado recebido do ESP
3. O navegador consulta `GET /api/estado` (sem precisar de MQTT no celular)
4. Os comandos do navegador vão por `POST /api/comando`:
   - `{"comando":"reset"}` → publica `1` em `contvas/hidrometro/reset`
   - `{"comando":"wifi","valor":"SSID|SENHA"}` → publica em `contvas/hidrometro/wifi`

### Endpoints

- `GET /api/estado` → `{ conectado, ultimaMensagem, dados, topic, broker }`
- `POST /api/comando` → `{ comando: "reset" }` ou `{ comando: "wifi", valor: "SSID|SENHA" }`

## Alarme de vazão anormal / provável rompimento

O servidor analisa o consumo e classifica o estado em:

- 🟢 **verde** — dentro da curva histórica
- 🟡 **amarelo** — pico fora da curva normal (vazão ≥ 4× pico ou dia ≥ 1,6× pico diário previsto)
- 🔴 **vermelho** — vazão muito acima do normal por muito tempo (provável rompimento)

A curva de aprendizado usa o diário acumulado (`diario.json`) e fica pronta
após **7 dias** de consumo válido (`ALARME_MIN_DIAS`, padrão `7`). A janela de
rompimento padrão é de **2 horas** (`ALARME_JANELA_MS`).

Endpoints:

- `GET /api/alarme` → `{ nivel, motivo, curva, evento, ultimoAlerta, historicoEventos, config, janela }`

### Simulação em minutos

Para validar o alarme sem esperar 7 dias, use o ambiente isolado em
`simulacao/` (porta **8090**, dados próprios, sem tocar nos arquivos reais).
Veja `simulacao/README.md`.

```powershell
node simulacao\alarme-sim.js   # terminal 1 — servidor simulado em :8090
node simulacao\roteiro.js      # terminal 2 — percorre verde → amarelo → vermelho
```

