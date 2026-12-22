# Auditoria de segurança — GitLab MRs (OpenChamber)

Data: 2026-12-22. Escopo: código da extensão em `service/`, `panel/`, manifest (`package.json`) e testes. Objetivo: garantir que tokens/segredos não vazem para respostas HTTP da extensão, logs, painel, Work Status, notificações, arquivos de estado ou URLs abertas.

## Segredos e onde vivem

| Segredo | Onde fica | Quem lê | Nunca sai para |
| --- | --- | --- | --- |
| Token GitLab (`token`, secret) | `guest-auth.json` do host, em **plaintext** (`guests.gitlab-mr.extensionSettings.token.value`) no OpenChamber 2.11.1; lido via `serviceHost.readSettings()` no processo do serviço | apenas serviço local | painel, Work Status, `/status`, `/mrs`, `/settings`, logs, `watch-state.json` |
| Token do serviço local (`OPENCHAMBER_SERVICE_TOKEN`) | variável de ambiente do processo do serviço | serviço | painel, respostas HTTP, logs |
| Token de acesso ao OpenCode | `OPENCHAMBER_SERVICE_TOKEN`/`OPENCHAMBER_OPENCODE_URL` no serviço com capability `opencode` | chamadas read-only ao OpenCode | respostas, logs |

- O token GitLab só é enviado como header `PRIVATE-TOKEN` para `https://{host}/api/v4/...`, onde `host` vem de `normalizeHost` (HTTPS, sem credenciais/path/query/hash) e precisa casar com o remote do projeto.
- O painel não recebe `OPENCHAMBER_SERVICE_TOKEN` nem o token GitLab; fala com o serviço pelo proxy `host.serviceRequest` do OpenChamber.
- O estado persistido (`watch-state.json`) guarda apenas `project` e `lastIid`; nunca token, título, descrição ou URL.

## Controles verificados

- **Serviço HTTP local:** escuta em `127.0.0.1`; todas as rotas (inclusive `/health`) exigem `Authorization: Bearer <token>` com comparação de tempo constante (`timingSafeEqual`); respostas JSON sem CORS e com `Cache-Control: no-store` e `X-Content-Type-Options: nosniff`; corpo de request limitado a 16 KiB.
- **Settings pelo serviço:** `GET /settings` devolve apenas ids públicos (`PUBLIC_SETTING_IDS`) e `tokenConfigured: boolean`; `POST /settings` aceita apenas ids do manifest, força `secret: true` para `token`, encaminha `PATCH /api/guests/gitlab-mr/settings` para o host e devolve somente `settings` públicos + `secretsSet` (nomes), nunca o valor do token. O `origin` do app é validado (sem credenciais/path/query/hash; `http:` só para loopback; `https:` permitido) e as mensagens de erro do salvamento são genéricas (`Host answered HTTP N.` / `Could not save the setting.`), sem ecoar corpo/segredo.
- **Fila de requests outbound:** `fetch` para GitLab, OpenCode e host de settings usa `redirect: 'error'`, impedindo que um `302` leve headers `PRIVATE-TOKEN`/`Authorization` para outro host.
- **Respostas GitLab:** `sanitizeMergeRequest` limita tamanho dos campos, aceita apenas `http/https` em `web_url` e descarta URLs com `user:password@`; falhas HTTP/JSON/rede viram mensagens fixas sem corpo do GitLab e sem token (coberto por testes).
- **Remote Git:** `parseRemoteUrl` extrai apenas `host` e `path`; `user:token@` é descartado antes de qualquer retorno; erros são códigos (`not-a-repo`, `no-remote`, `no-project`), sem URL nem conteúdo do `.git/config`.
- **Logs:** os logs do serviço usam apenas o tipo/nome/código do erro (`errorTag`), nunca `error.message` ou settings; teste injeta erros com o PAT e o token de serviço e confirma que nenhum aparece no log.
- **Painel:** não usa `eval`/`new Function`/`localStorage`/`sessionStorage`/`fetch` direto; `innerHTML` é usado somente para ícones SVG estáticos; dados de MR/projeto entram via `textContent`/atributos e o banner do SDK usa `setText` (`textContent`). O snapshot de settings no painel passa por `publicSettingsSnapshot`, que só aceita ids não secretos do schema; o input de token é `type="password"`, limpo após salvar e nunca é preenchido de volta. Token só transita no corpo de um `POST /settings` local no momento em que o usuário o digita/salva.
- **OpenCode:** cliente read-only (`/api/project`, `/api/session/active`, `/api/session/<id>`, `/api/session?limit=500`), sem endpoints de mensagens/conteúdo; bearer só no header; `redirect: 'error'`; erros incluem apenas rota/status.
- **Estado/notificações:** arquivo atômico com diretório `0700` (POSIX) e arquivo `0600`; conteúdo sanitizado (apenas `lastIid`/`project`); notificações são truncadas nos limites do host e não incluem segredo.
- **Manifest:** o campo `token` é declarado com `secret: true`; a capability `opencode` dá apenas metadados; `sessions` só metadados/navegação.

## Correções aplicadas nesta auditoria

1. `service/gitlab.ts`, `service/opencode.ts`, `service/app.ts`: `redirect: 'error'` em todos os `fetch` outbound (evita encaminhar credenciais em redirecionamento).
2. `service/app.ts`: comparação de bearer com `timingSafeEqual`; headers `nosniff`; logs com apenas `errorTag`; `origin` do painel restrito (`http:` só loopback; `https:` sem credenciais/path/query/hash); erro de settings nunca relê corpo do host (mensagem genérica); `publicSettings` ignora propriedades herdadas.
3. `service/gitlab.ts`: `web_url` com `user:password@` é rejeitada.
4. `panel/settings-schema.ts` + `panel/main.ts`: `publicSettingsSnapshot` impede que qualquer campo secreto vindo do host entre no estado do painel.
5. `service/notifications.ts`: diretório do estado criado com `0700`.
6. Testes: origem restrita/erro sem eco, log sem tokens, `redirect: 'error'` em GitLab/OpenCode, URL de MR com credenciais descartada, snapshot público sem token (`npm run check`: 56 testes).

## Limites residuais (fora do alcance do código da extensão)

- O token GitLab mora em `guest-auth.json` do OpenChamber **sem criptografia em repouso** (JSON plaintext com `token.value`; confirmado nesta máquina no OpenChamber 2.11.1). A extensão não escreve nem lê esse arquivo diretamente — usa `readSettings()` — e não cria cópias nem devolve o valor; qualquer processo/usuário com acesso ao perfil do SO (ou backup/sync/malware) consegue ler o arquivo. Proteção em repouso depende do SO/host (ACL da pasta, não sincronizar o arquivo); o serviço não tem como criptografar um secret gerenciado pelo host no contrato atual.
- O endpoint local do host (`/api/guests/gitlab-mr/settings` e o proxy de service) é a fronteira de confiança do OpenChamber; a extensão assume que o host aplica o isolamento dele (iframe sandbox/opaque origin, proxy com bearer). Qualquer processo local que consiga falar com o host como o app pode alterar settings — comportamento do host, fora do controle do serviço.
- Durante a digitação/salvamento do token, o valor passa em memória pelo frame do painel e pelo proxy local do host (loopback) até o serviço/host; não é exibido, armazenado no frame nem retorna em respostas.
- `origin` HTTPS arbitrário é aceito no `POST /settings` para suportar acesso web remoto; o `PATCH` só vai para o caminho fixo `/api/guests/gitlab-mr/settings` e não envia nenhum token existente (apenas o valor informado no próprio salvamento). Em HTTP, só origens loopback são aceitas.
