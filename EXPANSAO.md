# CONTROL_VAS — Plataforma de expansão

Documento de referência para expandir o projeto sem reescrever o core.

Foi adicionado um conjunto de módulos **plugáveis** (padrão `criarXxx()`
igual ao `alarme.js`), todos configuráveis por JSON em `DATA_DIR/_config/`
e expostos em endpoints REST. O dashboard atual continua intacto — as
novas funcionalidades são aditivas.

---

## 1. Módulos novos

| Arquivo | Papel | Persistência (em `DATA_DIR/_config/`) |
|---|---|---|
| `eventos.js` | Barramento de eventos em memória (pub/sub) | — |
| `ferramentas.js` | Utilidades (slug, número, ISO, JSON atômico) | — |
| `dispositivos.js` | Registro de dispositivos e barramentos | `dispositivos.json`, `estado-dispositivos.json` |
| `dashboards.js` | Dashboards declarativos (widgets JSON) | `dashboards.json` |
| `sites.js` | Multi-site com logo, cores, nome (multi-cliente) | `sites.json` |
| `public/expand.js` | Aplica branding e renderiza widgets extras no PWA | — |

Variáveis de ambiente novas (todas opcionais):

| Variável | Default | Uso |
|---|---|---|
| `SITE_PADRAO` | `default` | Site exibido quando nada é resolvido |
| `DISPOSITIVO_ID` | `principal` | Id do dispositivo criado automaticamente |
| `DISP_OFFLINE_MS` | `300000` (5 min) | Tempo para marcar dispositivo offline |

Os dados de configuração vão em `DATA_DIR/_config/`. Com o compose atual
(`DATA_DIR=/data`), tudo fica persistido no volume.

---

## 2. Dispositivos e barramentos (sensores, atuadores, ESP32, redes)

### Tipos de dispositivo prontos (`TIPOS` em `dispositivos.js`)
`hidrometro`, `sensor`, `temperatura`, `umidade`, `pressao`, `nivel`,
`bomba`, `rele`, `esp32` — cada um com `canais` e `comandos` sugeridos.
Novos tipos podem ser adicionados no próprio objeto `TIPOS` (ou virar
"tipo genérico" via `canais`/`comandos` no cadastro).

### Barramentos prontos (`BARRAMENTOS` em `dispositivos.js`)
`mqtt`, `rs485`, `lora`, `mesh` (ESP-NOW/mesh), `http`, `serial`.
Cada barramento tem `id`, `tipo`, `nome`, `parametros` (ex.: `porta`,
`baud`, `frequencia`, `app_eui`, `host`, `topico_base`) e `ativo`.

### Endpoints

```
GET    /api/catalogo                     tipos, barramentos, tipos de widget
GET    /api/dispositivos?site=&tipo=      lista (com estado: online, última leitura)
POST   /api/dispositivos                 cria dispositivo
PUT    /api/dispositivos/:id             atualiza
DELETE /api/dispositivos/:id             remove
POST   /api/dispositivos/:id/comando     { comando, valor }  (liga/desliga/reset/...)
POST   /api/dispositivos/:id/leitura     { ...dados }        (ingestão pontual)
POST   /api/ingestao                     { dispositivo, barramento, dados }  (gateway único)

GET    /api/barramentos
POST   /api/barramentos
PUT    /api/barramentos/:id
DELETE /api/barramentos/:id
```

### Como plugar um novo meio de comunicação (RS485, LoRa, Mesh...)
O core já não precisa saber do transporte. Um "driver" externo
(script, gateway ou serviço) só precisa:

```
POST /api/ingestao
{ "dispositivo": "esp32-bomba-01", "barramento": "lora-1",
  "dados": { "estado": 1, "corrente_a": 3.8, "horas": 412 } }
```

e para comandos, ouvir o evento `comando` (ou usar `POST /api/dispositivos/:id/comando`).
No `server.js` existe `eventos.on('comando', ev => ...)`: basta adicionar
um handler que publique no driver (MQTT, serial RS485, ou HTTP do gateway mesh).

### Exemplo: cadastrar um relé e uma bomba via MQTT

```powershell
$b = @{ comando = "criar" }
Invoke-RestMethod -Method Post -Uri http://localhost:8080/api/dispositivos `
  -ContentType 'application/json' `
  -Body '{"id":"bomba-1","nome":"Bomba cisterna","tipo":"bomba","site":"clienteA","barramento":"mqtt-padrao","endereco":"contvas/clienteA/bomba1","canais":["estado","corrente_a","horas"]}'
```

---

## 3. Dashboards expansíveis (contadores, gráficos, botões)

O dashboard padrão passou a ser **dados** (`data/dashboards.json`) — o
HTML continua renderizando o layout atual, e a aba "Painel expandido"
mostra widgets extras configurados no JSON.

### Tipos de widget (`TIPOS_WIDGET` em `dashboards.js`)

| Tipo | Precisa de | O que mostra |
|---|---|---|
| `gauge` | `fonte.dispositivo` + `fonte.canal` | medidor + valor |
| `contador` | `fonte.dispositivo` + `fonte.canal` | valor numérico |
| `indicador` | `fonte.dispositivo` + `fonte.canal` | estado liga/desliga |
| `linha` | `fonte.historico` | série temporal (ECharts) |
| `barra` | `fonte.api` (ex.: `/api/consumo/horas?dias=7`) | barras |
| `botao` | `fonte.dispositivo` + `acao.comando` | botão de acionamento |

### Endpoints

```
GET    /api/dashboards                        lista
POST   /api/dashboards                        cria (com widgets)
PUT    /api/dashboards/:id                    atualiza (nome/site/padrão/widgets)
DELETE /api/dashboards/:id                    remove
POST   /api/dashboards/:id/widgets            adiciona widget
PUT    /api/dashboards/:id/widgets/:wid       atualiza widget
DELETE /api/dashboards/:id/widgets/:wid       remove widget
GET    /api/dashboard?id=...                  dashboard resolvido (widgets + valores atuais)
```

### Exemplo: adicionar um contador de corrente da bomba

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:8080/api/dashboards/padrao/widgets `
  -ContentType 'application/json' `
  -Body '{"id":"w_corrente","tipo":"contador","titulo":"Corrente bomba","unidade":"A","formato":{"casas":2},"largura":"meia","fonte":{"dispositivo":"bomba-1","canal":"corrente_a"}}'
```

> Observação: os **ids** de widget/dispositivo/site passam por `slug()` — então
> `w_corrente` é gravado como `w-corrente`. Use hífen ou confira o `id`
> devolvido na resposta. O mesmo vale para `id` de site (`clientea` fica
> `clientea`; `cliente-a` fica `cliente-a`).

Para criar um dashboard separado (ex.: do site `clienteA`):

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:8080/api/dashboards `
  -ContentType 'application/json' `
  -Body '{"id":"cliente-a","nome":"Cliente A","site":"clientea","widgets":[...]}'
```

---

## 4. Sites para clientes (logo, nome, cores)

Cada site é uma marca. Resolução do site **em ordem**:
`?site=<slug>` → header `X-Site` → `Host` (ex.: `agua.clientea.com.br`) →
`SITE_PADRAO` → `default`.

O `public/expand.js` chama `GET /api/site` no carregamento e aplica no DOM:
título, subtítulo, logo (`logoUrl`), favicon, cores (`corPrimaria`,
`corSecundaria`) e rodapé (`rodape`).

### Endpoints

```
GET    /api/site            site resolvido para o pedido atual
GET    /api/sites           lista todos
POST   /api/sites           cria
PUT    /api/sites/:id       atualiza (nome, logoUrl, corPrimaria, dominio, ...)
DELETE /api/sites/:id       remove (exceto "default")
```

### Campos de um site

```json
{
  "id": "cliente-a",
  "nome": "Águas do Cliente A",
  "titulo": "Águas Cliente A",
  "subtitulo": "Monitoramento inteligente",
  "logoUrl": "https://.../logo-clientea.png",
  "faviconUrl": "",
  "corPrimaria": "#38bdf8",
  "corSecundaria": "#a78bfa",
  "tema": "escuro",
  "site": "clientea",
  "dominio": "agua.clientea.com.br",
  "contato": "(11) 99999-0000",
  "rodape": "Águas Cliente A — todos os direitos reservados"
}
```

Fluxo multi-cliente sugerido:
1. `POST /api/sites` com o site do cliente.
2. Apontar o subdomínio/DNS para o app (Traefik/Easypanel) — o `dominio`
   do site identifica automaticamente o cliente pelo `Host`.
3. Cadastrar dispositivos desse site com `site: "<slug do site>"`.
4. Criar um dashboard com `site: "<slug>"` e os widgets do cliente.

---

## 5. Barramento de eventos (para integrações futuras)

`eventos.emit(...)` já é usado para:
- `leitura` e `leitura:principal` (toda mensagem MQTT recebida)
- `comando` (todo comando despachado por `/api/dispositivos/:id/comando`)
- `dispositivo:offline` (watchdog de 60 s, timeout `DISP_OFFLINE_MS`)

Para plugar qualquer automação nova (n8n, webhook, Telegram, alarme
por nível, etc.) basta no `server.js`:

```js
eventos.on('leitura', (ev) => { /* ... */ });
```

Métricas em `GET /api/eventos` (`stats()` mostra contagem por evento e
quantidade de ouvintes).

---

## 6. Checklist para adicionar um dispositivo novo

1. **Cadastro**: `POST /api/dispositivos` (tipo, site, barramento, endereço, canais, comandos).
2. **Transporte**: se não for MQTT, o driver envia `POST /api/ingestao` com `{dispositivo, barramento, dados}`.
3. **Comando**: `POST /api/dispositivos/:id/comando` (o driver ouve `eventos.on('comando', ...)` para publicar no barramento).
4. **Dashboard**: `POST /api/dashboards/<id>/widgets` com `fonte.dispositivo` e o `canal`.
5. **Site** (se novo cliente): `POST /api/sites` + apontar DNS/subdomínio.

Nenhum desses passos exige alterar `server.js` ou `index.html` —
com exceção do driver de transporte (que só precisa saber publicar/consumir
o barramento) e de um widget visual novo (que entra em `public/expand.js`).
