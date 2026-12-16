# Simulação do alarme de vazão anormal / provável rompimento

Este diretório contém um **ambiente isolado de simulação** para validar o
detector de vazão anormal (`../alarme.js` + `../server.js`) em **minutos** em
vez de **7 dias**. Nada aqui toca nos dados reais do projeto
(`../diario.json`, `../historico.json`, MQTT/ESP real).

## Como funciona a simulação

`alarme-sim.js` sobe o **mesmo `server.js`** (mesma lógica, mesma UI `public/`)
numa **porta separada (`8090`)**, com variáveis de ambiente curtas:

| Variável | Valor na simulação | Padrão (produção) |
|---|---|---|
| `PORT` | `8090` | `8080` |
| `SIM` | `1` (habilita `/api/sim/*`) | desligado |
| `ALARME_MIN_DIAS` | `3` | `7` |
| `ALARME_JANELA_MIN` | `2` (minutos) | — |
| `ALARME_JANELA_MS` | — | `7200000` (2 h) |
| `ALARME_MIN_LITROS` | `2` | `30` |
| `ALARME_MIN_PICO_LPM` | `1` | `2` |
| `HIST_FILE` | `simulacao/historico-sim.json` | `historico.json` |
| `DIARIO_FILE` | `simulacao/diario-sim.json` | `diario.json` |
| `MQTT_HOST` / `MQTT_PORT` | `localhost` / `9` (offline) | broker real |

> O módulo `alarme.js` aceita `JANELA_ROMPIMENTO_MIN` (minutos) para
> sobrepor a janela padrão em milissegundos; o `server.js` já repassa
> `ALARME_JANELA_MIN` para ele.

## Roteiro de teste (`roteiro.js`)

O roteiro injeta dados e consulta o estado a cada passo:

1. **Aprendizado** — `POST /api/sim/dia` com 3 "dias" (10 L, 12 L, 11 L) →
   curva fica `pronta=true`, pico diário = 12 L, limiar amarelo = 19,2 L.
2. **Pico isolado** — `POST /api/sim/leitura` com 20 L/min → 🟡 **amarelo**
   (vazão ≥ 4× o pico de vazão observado).
3. **Vazão sustentada** — leituras de 60 L/min a cada 2 s → 🔴 **vermelho**
   quando atinge **os dois** critérios:
   - vazão ≥ 4× pico de vazão por **≥ 60%** da janela de rompimento
     (2 min → 72 s);
   - litros na janela ≥ `max(minLitros, picoDiario × (limiarVermelhoDia − 1))`
     (no teste: 12 × 4 = **48 L**).
4. **Retorno ao normal** — leitura de vazão 0; volta a 🟢 quando a janela
   esvazia.

## Resultado observado (2026-12-16)

| Etapa | Nível | Motivo |
|---|---|---|
| 3 "dias" de aprendizado | 🟢 verde | curva atualizada (pico 12 L, limiar 19,2 L) |
| Pico isolado (20 L/min) | 🟡 amarelo | pico acima da curva normal |
| Vazão sustentada (60 L/min) | 🔴 vermelho em ~93 s | vazão anormal sustentada — provável rompimento |
| Retorno ao normal | 🟡 amarelo | resíduo do pico na janela (volta a verde ao esvaziar) |

✅ Funcionamento confirmado. Depois do teste, o servidor real (porta 8080)
voltou à **regra normal de 7 dias** com janela de rompimento de **2 horas**.

## Como rodar a simulação

Terminal 1 — sobe o servidor simulado (porta 8090):

```powershell
cd "C:\Users\wfern\OneDrive\Área de Trabalho\CONT.VAS\app"
node simulacao\alarme-sim.js
```

Terminal 2 — executa o roteiro (leva ~3 min pelo tempo real da janela):

```powershell
cd "C:\Users\wfern\OneDrive\Área de Trabalho\CONT.VAS\app"
node simulacao\roteiro.js
```

Para ver a UI durante a simulação, abra `http://localhost:8090`.

Para encerrar a simulação sem afetar o servidor real:

```powershell
$c = Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue
if ($c) { Stop-Process -Id $c[0].OwningProcess -Force }
```

## Endpoints de simulação (somente com `SIM=1`)

Definidos em `../server.js` dentro de `if (process.env.SIM === '1')`:

- `POST /api/sim/dia` — `{ "dia": "2026-12-01", "litros": 10 }` injeta um dia
  no diário simulado e recalcula a curva.
- `POST /api/sim/leitura` — `{ "vazao_lpm": 60, "total_l": 1234 }` injeta
  uma leitura como se fosse o ESP (passa pelo mesmo processamento).
- `POST /api/sim/reset` — limpa diário, histórico e estado do alarme.

## Arquivos

- `alarme-sim.js` — bootstrap do servidor de simulação (define `SIM=1`, porta
  `8090`, arquivos próprios e parâmetros curtos).
- `roteiro.js` — script de teste que percorre 🟢 → 🟡 → 🔴 → normal.
- `diario-sim.json`, `historico-sim.json` — dados gerados pela simulação.
- `sim.out.log`, `sim.err.log` — saída do servidor simulado.
