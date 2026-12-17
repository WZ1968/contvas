# Broker MQTT local (Mosquitto)

O `docker-compose.yml` sobe um **Mosquitto** proprio no lugar do
`broker.hivemq.com` (publico, sem autenticacao).

## Arquivos

| Arquivo | Para que serve |
|---|---|
| `mosquitto.conf` | Config do broker (porta 1883, auth, persistencia, logs). |
| `mosquitto.passwd` | Usuarios/senhas do broker (**nao versionar** - veja `.gitignore`). |
| `gerar-senha.sh` | Cria/atualiza o `mosquitto.passwd` usando o proprio container. |

## 1) Criar o usuario do broker

Na pasta `app`:

```bash
sh mqtt/gerar-senha.sh                  # usuario "contvas" + senha aleatoria
# ou
sh mqtt/gerar-senha.sh contvas minhasenha
```

O script imprime a senha (quando gerada) e cria `mqtt/mosquitto.passwd`.
Se nao tiver shell bash (Windows puro), rode pelo Git Bash, WSL, ou
pelo terminal do EasyPanel.

## 2) Passar as credenciais para o app

Crie `.env` (copie de `.env.example`):

```
MQTT_USER=contvas
MQTT_PASS=<a senha aberta pelo script>
```

O `docker-compose.yml` le `MQTT_USER`/`MQTT_PASS` do ambiente e passa para o
servico `app`. O `server.js` usa essas variaveis na conexao MQTT.

## 3) ESP32

No firmware (`include/config.h`), troque:

```c
#define MQTT_HOST   "SEU_DOMINIO_OU_IP"
#define MQTT_PORT   1883
#define MQTT_USER   "contvas"
#define MQTT_PASS   "<a senha>"
```

Se o ESP estiver na mesma rede do servidor/Easypanel, o IP/host precisa
chegar na porta 1883. Em facilidades sem acesso direto, use um tunnel/VPN
ou mantenha o broker publico so para o ESP (nao recomendado).

## Modo teste sem senha

Para rodar localmente sem criar `.env`, edite `mqtt/mosquitto.conf`:

```
allow_anonymous true
#password_file /mosquitto/config/mosquitto.passwd
```

e remova o mount `./mqtt/mosquitto.passwd:/mosquitto/config/mosquitto.passwd:ro`
do `docker-compose.yml` (senao o Docker cria um diretorio vazio no lugar do
arquivo e o broker reclama).

> **Producao:** use sempre usuario/senha. Hoje o app/ESP usam
> `broker.hivemq.com` publico; migrar para este broker e o proximo passo de
> seguranca (ver `BACKLOG-arquitetura.md`, item 7).
