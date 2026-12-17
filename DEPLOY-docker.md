# CONTROL_VAS — Deploy com Docker (`docker-compose.yml`)

Registrado em: 2026-12-17
Escopo: **fundação** — backend, broker MQTT, banco (volume) e frontend (PWA)
rodando em containers com **restart automático**.

> Nota: o frontend (PWA em `public/`) é servido pelo próprio Express no
> container `app`; não há um serviço separado de frontend.
> O "banco" hoje é JSON (`diario.json` + `historico.json`) persistido no volume
> `app-data`; a migração para SQLite/Postgres é o próximo passo (backlog item 3).

## O que sobe no compose

| Serviço | Imagem | Porta | Função |
|---|---|---|---|
| `app` | build local (`Dockerfile`) | `8080` | Node/Express: API + PWA + ponte MQTT |
| `mosquitto` | `eclipse-mosquitto:2` | `1883` | Broker MQTT próprio (substitui `broker.hivemq.com`) |

Volumes:

- `app-data` → `/data` no `app` (`diario.json`, `historico.json`) — sobrevive a
  restart, redeploy e recriação do container.
- `mqtt-data` / `mqtt-log` → dados e logs do Mosquitto.

Todos os serviços têm `restart: unless-stopped`: se o processo cair ou o host
reiniciar, o Docker sobe o container de novo sozinho (desde que ele tenha sido
iniciado pelo compose e não parado manualmente).

## Passo a passo (servidor / Easypanel)

### 1. Credenciais do broker

Na pasta `app`:

```bash
sh mqtt/gerar-senha.sh                 # usuario "contvas" + senha aleatoria
```

O script cria `mqtt/mosquitto.passwd` e imprime a senha. Copie `.env.example`
para `.env` e preencha `MQTT_USER`/`MQTT_PASS` com o que o script mostrou.

> O `mqtt/mosquitto.passwd` e o `.env` **não são versionados** (`.gitignore`).
> O arquivo placeholder `mqtt/mosquitto.passwd` existe só para o bind mount não
> virar diretório; ele fica vazio/ignorado até o script rodar.

### 2. Subir a stack

```bash
docker compose up -d --build
docker compose ps          # os dois devem ficar "healthy"/"running"
docker compose logs -f app
```

No Easypanel: criar o serviço como **Compose** apontando para o repositório
(o `docker-compose.yml` fica na raiz do `app/`), ou manter o serviço atual e
trocar a fonte para o compose. O proxy/Traefik continua fazendo o TLS; o
container só expõe HTTP 8080 (`HTTPS=0`).

### 3. Verificar

```bash
curl http://localhost:8080/health
# {"ok":true,"uptime":..., "mqtt":true, "broker":"mosquitto:1883"}
```

- `mqtt: true` = o `app` está conectado ao Mosquitto interno.
- `https://controlvas.wzincendio.com.br/` continua respondendo 200 pelo proxy.

## Saúde e auto-recuperação

- `GET /health` (novo em `server.js`): responde 200 se o processo está de pé
  (não exige MQTT conectado). Usado pelo `HEALTHCHECK` do Docker.
- `HEALTHCHECK` no `Dockerfile` (`wget /health`) e no compose.
- `restart: unless-stopped` nos dois serviços.
- O `mqtt` do Node já tem `reconnectPeriod: 5000` — se o Mosquitto reiniciar, o
  `app` reconecta sozinho.

## Migrar os ESPs para o broker local (opcional agora)

Hoje o firmware (`include/config.h`) ainda aponta para `broker.hivemq.com`.
Para usar o Mosquitto do compose:

```c
#define MQTT_HOST   "SEU_DOMINIO_OU_IP_DO_SERVIDOR"
#define MQTT_PORT   1883
#define MQTT_USER   "contvas"
#define MQTT_PASS   "<senha do .env>"
```

O `app` no compose já fala com o broker pelo nome interno `mosquitto:1883`.
Se o ESP ficar na rede local de um cliente (sem alcançar o servidor), mantenha
o broker público só para o ESP até definir VPN/túnel.

## Comandos úteis

```bash
docker compose ps                    # status
docker compose logs -f app           # logs do backend
docker compose logs -f mosquitto     # logs do broker
docker compose restart app           # reinicia so o app
docker compose up -d --build         # atualiza apos mudar codigo
docker compose down                  # para tudo (volumes preservados)
docker compose down -v               # para e APAGA os volumes (cuidado!)
```
