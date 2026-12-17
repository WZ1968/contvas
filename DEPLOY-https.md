# CONTROL_VAS — Diagnóstico HTTPS / deploy (em andamento)

Registrado em: 2026-12-16
Status: **RESOLVIDO em 2026-12-17** — Let's Encrypt emitiu o certificado do app.
- Cert: issuer `Let's Encrypt`, CN `YR1`, alt `DNS:controlvas.wzincendio.com.br`, válido até 17/03/2027.
- `https://controlvas.wzincendio.com.br/` → 200 (app CONTROL_VAS); `/api/alarme` → 200 (nível verde, "aprendendo").
- Cadeia TLS validada (`secure: true`); HTTP :80 → 301 HTTPS.
- O bloqueio/acme abaixo é o histórico do diagnóstico (mantido para referência).

## Ambiente
- Painel: https://easypanel.wzincendio.com.br (projeto `curso`, app/service `control-vas`)
- Domínio do app: `controlvas.wzincendio.com.br`
- IP do servidor: `143.95.160.73`
- DNS: `controlvas.wzincendio.com.br` → A `143.95.160.73` (OK)
- Repositório git local: `C:\Users\wfern\OneDrive\Área de Trabalho\CONT.VAS\app`
  - remote `origin`: https://github.com/WZ1968/contvas.git
  - branch `main`

## Sintomas observados
1. `https://controlvas.wzincendio.com.br` responde, mas o certificado servido é o
   **autoassinado do Easypanel**:
   - subject CN = `Easypanel`
   - valid_to = Aug 31 20:05:38 2036 GM
   - (deveria ser `Let's Encrypt`)
2. Porta 80 funciona: `http://controlvas.wzincendio.com.br/` → `301` para `https://...`.
3. Desafio ACME: `http://controlvas.wzincendio.com.br/.well-known/acme-challenge/<token>`
   → **404** (isolado do token, não 200).
4. Contraste: o domínio do painel `easypanel.wzincendio.com.br` TEM cert válido do
   Let's Encrypt (`issuer O = Let's Encrypt`, CN `YR2`, alt `DNS:easypanel.wzincendio.com.br`).
   Ou seja: o ACME do servidor funciona em geral; o problema é específico do domínio do app.

## O que já foi tentado
- Restart do Traefik pelo painel (Easypanel > Server > Traefik > Restart) → "Easypanel service was restarted".
  Resultado: permaneceu 404 no challenge e cert Easypanel.
- Re-salvar o "Let's Encrypt Email" (`wfernandozini@gmail.com`) em
  Settings > Server > Traefik > (geral) → notificação "Traefik Config Updated".
  Resultado: idem, sem emissão.
- Monitoramento do cert por TLS em vários intervalos após cada ação — sempre "Easypanel".

## O que NÃO deu para verificar
- Log do Traefik no painel: menu Traefik > Logs abre um terminal xterm (canvas) que não
  expõe o texto no DOM — não foi possível ler a mensagem de erro do ACME pela UI.
- A página Domains do app mostra o domínio custom
  (`https://controlvas.wzincendio.com.br/` e `http://curso_control-vas:8080/`) mas o botão
  "Edit" não abriu diálogo pela automação.

## Próximos passos (para retomar amanhã)
1. No Easypanel: app `control-vas` > aba **Domains** > clicar **Edit** no domínio
   `https://controlvas.wzincendio.com.br/`:
   - confirmar que o domínio está como ativo/HTTPS (e não "pending");
   - testar **Make primary** no domínio custom;
   - se nada mudar, **Remove** o domínio e **Add Domain** de novo (força criar novo router
     e tentar a emissão do cert).
2. Via **SSH/terminal do servidor** (Easypanel Console):
   - `docker ps` para achar o container do Traefik;
   - `docker logs <traefik> 2>&1 | Select-String -Pattern 'acme|ACME|certificate|error'`
     (Windows/PowerShell) ou `grep -iE 'acme|certificate|error'` (Linux) para ver o motivo real.
   - conferir a config dinâmica do Traefik (routers/services) do `controlvas` para ver se existe
     o router HTTPS com `tls.certresolver` apontando para o resolver Lets Encrypt.
3. Checar se a config do Traefik (Settings > Traefik > Environment / Custom Config) tem o
   resolver Let's Encrypt e o entrypoint `web`/`websecure` corretos.
4. Confirmar após cada tentativa com:
   ```powershell
   node -e "const tls=require('tls');const s=tls.connect({host:'143.95.160.73',servername:'controlvas.wzincendio.com.br',port:443,rejectUnauthorized:false},()=>{const c=s.getPeerCertificate();console.log(JSON.stringify({subj:c.subject&&c.subject.CN,iss:c.issuer&&c.issuer.O,valid:c.valid_to,alt:c.subjectaltname}));s.end();});s.on('error',e=>console.log('ERR',e.message));"
   ```
   Esperado: `iss` = `Let's Encrypt`, `alt` inclui `DNS:controlvas.wzincendio.com.br`.
5. Confirmar desafio ACME: `curl.exe -s -o NUL -w "%{http_code}\n" http://controlvas.wzincendio.com.br/.well-known/acme-challenge/probe` (com um token real emitido pelo Traefik deve retornar 200 durante a emissão).

## Comandos úteis (PowerShell 5.1 — não usar `&&`)
```powershell
# estado do cert
node -e "const tls=require('tls');const s=tls.connect({host:'143.95.160.73',servername:'controlvas.wzincendio.com.br',port:443,rejectUnauthorized:false},()=>{const c=s.getPeerCertificate();console.log(c.subject&&c.subject.CN, c.issuer&&c.issuer.O);s.end();});"

# status HTTP na 80 e redirecionamento
curl.exe -s -o NUL -w "status=%{http_code} redirect=%{redirect_url}\n" --max-time 10 "http://controlvas.wzincendio.com.br/"

# DNS
Resolve-DnsName controlvas.wzincendio.com.br -Type A
```

## Arquivos relacionados
- `PROGRESSO.md` — progresso geral do projeto (seção "Deploy / HTTPS do app").
- `simulacao/README.md` — simulação de alarme (não relacionada ao HTTPS).
