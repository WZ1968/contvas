#!/bin/sh
# Gera mqtt/mosquitto.passwd (usuario/senha do broker) usando o container.
# Uso:
#   sh mqtt/gerar-senha.sh                          # usuario "contvas" + senha aleatoria
#   sh mqtt/gerar-senha.sh contvas minhasenha       # usuario/senha explicitos
#   sh mqtt/gerar-senha.sh --add-outro user pass    # adiciona um usuario ao arquivo
set -e

DIR="$(cd "$(dirname "$0")" && pwd)"
PASSWD="$DIR/mosquitto.passwd"

if [ "$1" = "--add" ]; then
  USER="$2"; PASS="$3"
  [ -n "$USER" ] && [ -n "$PASS" ] || { echo "uso: $0 --add USUARIO SENHA"; exit 1; }
else
  USER="${1:-contvas}"
  PASS="${2:-$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)}"
fi

[ -f "$PASSWD" ] || : > "$PASSWD"
chmod 644 "$PASSWD" 2>/dev/null || true

docker run --rm -v "$PASSWD:/tmp/passwd" eclipse-mosquitto:2 \
  sh -c "mosquitto_passwd -b /tmp/passwd '$USER' '$PASS' && chmod 644 /tmp/passwd"

echo "OK - usuario '$USER' gravado em $PASSWD"
if [ "$1" != "--add" ] && [ -z "$2" ]; then
  echo "Senha gerada: $PASS"
  echo "Defina MQTT_USER=$USER e MQTT_PASS=<essa senha> no app (docker-compose) e no firmware."
fi
