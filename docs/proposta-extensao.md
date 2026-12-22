# Extensão OpenChamber: Merge Requests do projeto da sessão — proposta

Status: pesquisa concluída e implementação feita/validada em 2026-12-21 (ver Resultado). Observação: a proposta inicial era sem painel/iframe; a implementação final adicionou também um painel mínimo na rail (`panel.entry`) para ter ícone no menu lateral — a seção `statusSection.source` isolada não gera ícone na rail.

## Resumo da recomendação

Criar uma extensão **sem painel/iframe**: apenas um **serviço local** (`contributes.service`) + uma **seção desenhada pelo próprio OpenChamber no Work Status** (`contributes.statusSection.source`).

- O OpenChamber chama `GET /status` no serviço a cada N segundos, passando `directory` e `sessionId` da sessão atual. O serviço resolve o remote Git do projeto, consulta a API v4 do GitLab e devolve `GuestStatusView` (linhas nativas, tema do app, web/desktop/phone).
- Config em **Settings → Extensions**: `host` (ex.: `gitlab.wefor.com.br` ou `gitlab.com`) e `token` (`secret: true`, lido só pelo serviço via `readSettings()`). O token nunca passa por página/iframe.
- Funciona com GitLab self-managed e gitlab.com, porque o host é configuração do serviço (não `apiOrigin` fixo do manifest). Verificado que o remoto dos projetos do usuário é `gitlab.wefor.com.br` e `gitlab.com`.
- Requer OpenChamber **2.11.1** (instalado nesta máquina; SDK npm `@openchamber/sdk@2.11.1` correspondente).

## Evidências verificadas

| Fato | Fonte |
| --- | --- |
| OpenChamber instalado: `2.11.1` (FileVersion) | `C:\Users\Otagamo\AppData\Local\Programs\@openchamberelectron\OpenChamber.exe` |
| SDK atual: `@openchamber/sdk@2.11.1` | `https://registry.npmjs.org/@openchamber/sdk/latest` |
| Extensão pode ter só serviço + seção sem HTML (seção desenhada pelo app via `source`) | `https://unpkg.com/@openchamber/sdk@2.11.1/API.md` (§s13, §s14) |
| `GET /status` recebe `locale`, `directory`, `sessionId`; resposta `GuestStatusView` (máx. 16 linhas, resumo 60 chars, chips com URL, ações/controles via `POST`) | `API.md` §s14; `dist/status-view.d.ts` |
| `contributes.settings` aceita texto secreto; só o serviço lê (`readSettings()` de `createServiceHost`) | `API.md` §s30, §s35; `GUEST_SERVICES.md` |
| Exemplo real em produção: `resource-monitor` usa `statusSection.source: { path: "/status", interval: 5000 }` e lê `locale` de `url.searchParams` no serviço | `~/.config/openchamber/extensions/resource-monitor/{package.json,src/service/main.ts}` |
| `gitlab.wefor.com.br` é host padrão do `glab` e remoto de projetos de trabalho; `gitlab.com` é remoto deste repo | `~/.config/glab-cli/config.yml`; `git remote get-url origin` |
| API: `GET /projects/:id/merge_requests` (`state`, `scope`, `source_branch`, `order_by`, `sort`, `per_page`, `page`); `:id` pode ser path URL-encoded (`grupo%2Fprojeto`) | `https://docs.gitlab.com/api/merge_requests/` |
| Token PAT aceito em `PRIVATE-TOKEN: <token>` ou `Authorization: Bearer <token>` | `https://docs.gitlab.com/api/rest/authentication/` |
| Referência de resolução de remote Git (SCP/SSH/HTTPS, subgrupos, `.git`, worktree linkado) já resolvida em extensão local | `C:\Projetos\Outros\gitlab-pipelines-for-openchamber\panel\project-resolver.ts` |

## Arquitetura escolhida

```
Sessão no OpenChamber ──(directory, sessionId, locale)──► GET /status
                                                              │
                                             service/main.js (loopback 127.0.0.1, bearer do host)
                                              ├─ readSettings(): host + token (secret)
                                              ├─ lê .git/config do directory → remote → host/projeto
                                              └─ GET https://{host}/api/v4/projects/{path}/merge_requests
                                                              │
                                             GuestStatusView (linhas nativas) ◄── Work Status
```

### Manifest proposto (`package.json`)

```json
{
  "name": "openchamber-gitlab-mr",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "description": "Merge requests do projeto GitLab associado à sessão, no Work Status.",
  "openchamber": {
    "apiVersion": 1,
    "engines": { "openchamber": ">=2.11.1" },
    "id": "gitlab-mr",
    "name": "GitLab MRs",
    "icon": "git-merge-line",
    "contributes": {
      "statusSection": {
        "source": { "path": "/status", "interval": 5000 },
        "title": "Merge requests",
        "requiresProject": true
      },
      "service": {
        "entry": "service/main.js",
        "runtime": "host"
      },
      "settings": [
        {
          "title": "GitLab",
          "fields": [
            {
              "id": "host",
              "type": "text",
              "label": "GitLab host",
              "default": "gitlab.com",
              "description": "Hostname HTTPS do seu GitLab (ex.: gitlab.wefor.com.br)."
            },
            {
              "id": "token",
              "type": "text",
              "label": "Access token (read_api)",
              "secret": true,
              "description": "Personal access token somente leitura; lido apenas pelo serviço local."
            }
          ]
        }
      ]
    }
  }
}
```

Sem `panel.entry`, `page`, `attach`, `actions` ou `commands`: uma seção só com `source` não precisa de HTML/iframe nem de bundle de painel. Único capability pedido no diálogo de instalação: **Run a local service** (implícito por `service`).

### Contrato do serviço

- Bind apenas em `127.0.0.1:$OPENCHAMBER_SERVICE_PORT`; exigir `Authorization: Bearer $OPENCHAMBER_SERVICE_TOKEN` em todas as rotas, inclusive `/health` (`GUEST_SERVICES.md`).
- `GET /health` → 200 `{ ok: true }`.
- `GET /status` → `GuestStatusView` JSON:
  - `directory` (query) → ler `.git/config` (ou `.git` arquivo de worktree linkado → config do repo principal). Escolher `origin`, depois `upstream`, depois primeiro remote; extrair `host` + path do projeto (subgrupos, remove `.git`, aceita SCP `git@host:grupo/proj.git` e URLs).
  - Conferir que o host do remote é o host configurado; se divergir ou não houver repo/remote, devolver `note` em vez de consultar outro host.
  - Chamar `GET https://{host}/api/v4/projects/{encodeURIComponent(path)}/merge_requests?state=opened&scope=all&order_by=updated_at&sort=desc&per_page=15` com `PRIVATE-TOKEN`.
  - Linhas: até 16 (`GUEST_STATUS_VIEW_ROWS_MAX`), `id` único `mr-<iid>`, `label` (`!123`), `content.text` = título (≤200), `dot`/`badge` por estado/draft, `tooltip` com autor/branch alvo, `content.chips` ou ação/control para abrir `web_url`; `summary` ≤60 chars (ex.: `3 abertos · !12 !15 !18`). Um `note` opcional para carga parcial/erro.
  - `controls`: botão `refresh` → o app faz `POST /status` com `{ id }`; responder 2xx e invalidar cache. Qualquer erro de API vira `note` (401/403: token/escopo; 404: projeto não encontrado/sem acesso; 429: aguarda `Retry-After`; rede/TLS: mensagem curta sem token).
- Cache curto por projeto (~10 s) e timeout de ~10 s na chamada GitLab. Sem `keepRunning`: o app só chama `/status` enquanto a seção está aberta; quando dobra/oculta, o polling para.

### Fluxo de configuração

1. Instalar a pasta em **Settings → Extensions** (ou URL git com `service/main.js` commitado).
2. Aprovar **Run a local service**.
3. Em **Settings → Extensions → GitLab MRs**, preencher host e token (`read_api`).
4. Abrir uma sessão com projeto GitLab: a seção mostra os MRs abertos; sem token/host mostra `note` com instrução; sem projeto a seção fica oculta (`requiresProject`).

## Alternativas avaliadas e por que ficam de fora (por ora)

| Alternativa | Prós | Contras |
| --- | --- | --- |
| `integration.token` + `host.request` em página `statusSection.entry` | Zero serviço; token guardado pelo host em Settings → Integrations | `integration.token.apiOrigin` é estático no manifest: só um host fixo por pacote; não cobre `gitlab.wefor.com.br` e `gitlab.com`; ainda exige página HTML + bundle de painel |
| `statusSection.entry` (iframe próprio) + serviço | Lista rica: busca, paginação além de 16 linhas, filtros, badge na rail | Mais código (HTML/CSS/TS + UI kit + build de painel) para o MVP |
| Painel na rail (`contributes.panel`) + serviço | Mais espaço; badge de contagem | Menos ligado à sessão; exige clique e aprovação de painel |
| Extensão como git host (`sourceControl`) | Integra ao quadro Issues/PRs e badges | Duplica o GitLab embutido do OpenChamber e não é seção da sessão; escopo grande |
| Serviço + `contributes.settings` (escolhido) | Um pacote para qualquer GitLab HTTPS; token só no serviço; UI 100% nativa; celular/web/desktop | Depende da seção `source` (OpenChamber ≥2.11.1); limite de 16 linhas; exige serviço local |

## Estrutura de arquivos proposta

```
package.json                 # manifest + scripts (build, typecheck, test)
service/main.ts              # shell HTTP loopback + bearer + /health + /status (GET) + POST ações
service/git-remote.ts       # .git/config, worktree linkado, parse remote → {host, path}
service/gitlab.ts            # settings, fetch MRs, timeout, cache, erros → dados
service/status-view.ts       # GuestStatusView (linhas, summary, note)
service/*.test.ts            # testes unitários (parse remote, view, mapeamento de erro)
service/main.js              # bundle commitado (OpenChamber nunca compila)
README.md                    # instalação, configuração, segurança
```

Build: `bunx openchamber-guest-bundle --node service/main.ts service/main.js` (padrão já usado em `gitlab-pipelines`) ou esbuild `--bundle --platform=node`. Testes com `bun test`/`node --test` sobre as funções puras.

## Plano de implementação e validação real

1. Scaffold do manifest, settings e serviço com `/health` + `/status` fixo; build; instalar pastas em Settings → Extensions; confirmar que a seção aparece no Work Status e some sem projeto.
2. Resolução de projeto (remote/origin/worktree) + testes; validar com este repo (`gitlab.com/otagamo/openchamber-gitlab-mr`) e um projeto de trabalho (`gitlab.wefor.com.br/...`).
3. Cliente GitLab + renderização em linhas; testar com token real via `glab api`/API e comparar contagem/títulos com a lista do GitLab; validar estados: sem token, token inválido, sem escopo, projeto sem MRs, rede fora; conferir tela no OpenChamber via browser/desktop e troca de sessão/dobra.
4. Fechar lacunas do contrato no primeiro teste real: confirmar se `directory`/`sessionId` chegam em query string (o `locale` chega; `resource-monitor` lê assim) e se `requiresProject` funciona com seção só `source`; verificar como abrir `web_url` (chip) e o `POST` de controle/ação.

## Decisões em aberto (default sugerido)

- Host default: `gitlab.com` no manifest, usuário troca para `gitlab.wefor.com.br`; sem suporte simultâneo a dois hosts/tokens no MVP.
- Escopo dos MRs: abertos do projeto (`state=opened&scope=all`), mais recentes primeiro; filtro por branch da sessão fica para depois.
- Intervalo de polling: 5000 ms; pausa automática quando a seção está fechada.
- Se 16 linhas não bastarem, próxima etapa: adicionar `statusSection.entry`/painel usando o mesmo serviço.
- Ícone da seção sem `panel.entry`: validar se `openchamber.icon`/`icon` top-level é aplicado; se não, aceitar sem ícone ou incluir `panel` mínimo.

## Resultado da implementação e validação (2026-12-21)

Implementado exatamente no desenho acima:

- `package.json` com `statusSection.source` (`/status`, 5000 ms), `statusSection.requiresProject: true`, `service` (`service/main.js`, runtime host), `settings` (host texto default `gitlab.com`; token secreto). SDK de dev `@openchamber/sdk@2.11.1`; manifest validado com `parseManifestJson` do SDK.
- `service/{main,app,git-remote,gitlab,status-view}.ts` + testes; `service/main.js` bundleado com esbuild (`npm run check`: typecheck + build + 23 testes passando).
- Correção descoberta na validação real: o repo local `workplanner-collection` tem `origin` no GitHub e um remote `gitlab` no `gitlab.wefor.com.br`; o resolvedor agora escolhe primeiro o remote cujo host casa com o host configurado, depois origin/upstream/primeiro.
- Validação real no OpenChamber **2.11.1 desktop** em execução (porta local 57123): pasta instalada via `POST /api/guests`; serviço aprovado (`PUT /api/guests/gitlab-mr/capabilities`); host/token configurados via `PATCH /api/guests/gitlab-mr/settings`; `/status` real pelo serviço devolveu o MR `!6` de `desenvolvimento/workplanner-collection` (título, branch, URL, autor batem com `glab api`); na UI web do próprio OpenChamber a seção **Merge requests** apareceu no Work Status de `workplanner-manager-mcp` (nota de vazio) e de `workplanner-collection` (linha `!6 · deploy/datasource-standalone` com chip e botão Atualizar; clique em Atualizar reexibiu a seção sem erro). Screenshot em `docs/images/work-status-mr.png`.
- Confirmado em execução: o parser do SDK mapeia `id/name/icon` top-level para `contributes.panel` sem `entry`, mantendo o ícone da seção; `directory`/`locale` chegam em query string ao `/status`; `serviceRequest` avulso também funciona; o serviço é iniciado sob demanda e para ao desabilitar a extensão.

Adição pós-validação: `contributes.panel.entry: panel/index.html` (bundle IIFE `panel/main.js` com o UI kit) para exibir o ícone **GitLab MRs** no menu lateral; o painel chama `host.serviceRequest` em `/status` (GET a cada 10 s + POST refresh), renderiza o resumo, lista clicável (`host.openUrl` no `web_url` do MR), banner de erro/nota e botão Atualizar. Validado ao vivo em 2026-12-21 no OpenChamber 2.11.1: botão "GitLab MRs" presente na rail, painel listou `!6 · deploy/datasource-standalone` de `desenvolvimento/workplanner-collection` com resumo `1 aberto`; em projeto sem repo mostrou o banner "Este projeto não é um repositório Git."; screenshot em `docs/images/rail-panel.png`. `npm run check` continua verde (23 testes; manifest com `panel.entry` validado pelo SDK).

Ajuste de ícone/badge (2026-12-21): `openchamber.icon` passou para `git-pull-request` (renderiza `#oc-git-pull-request`; o valor anterior `git-merge-line` caía no ícone genérico `#oc-apps`). O painel da rail chama `host.setBadge(count)` com o total de MRs abertos (parse do início do `summary`, fallback contagem de linhas; `null` para 0/erro). Verificado ao vivo no OpenChamber 2.11.1: em `workplanner-collection` (1 MR) o botão da rail fica com `aria-label="GitLab MRs, 1 item"` e um ponto (`span` bg `--status-info`) no canto; não há contador numérico desenhado sobre o ícone (a API atual do host só faz ponto + número no tooltip/aria-label) e o badge só atualiza enquanto o frame do painel roda. Captura atualizada em `docs/images/rail-panel.png`; `npm run check` verde (23 testes).

Contador visível: como o badge do ícone da rail no host 2.11.1 é só ponto + tooltip, o cabeçalho do painel passou a mostrar um `mountBadge` numérico ao lado de `GitLab MRs` (ex.: `1`), mantendo o resumo `N aberto · projeto` e o `setBadge(count)` no ícone (ponto + `aria-label`/tooltip `GitLab MRs, N itens`). Verificado ao vivo em `workplanner-manager-frontend` com o MR `!12`: painel mostrou título `GitLab MRs` + badge `1` + linha `!12 · test/openchamber-mr-extension`; no ícone da rail fechada permanece ponto e contagem no tooltip, não número visível.

Redesign/inglês (2026-12-21): toda a interface da extensão foi traduzida para inglês (painel, controles, resumos, notas/erros do serviço, descrições das settings) e o painel da rail ganhou visual próprio com os tokens do host (`--oc-*`): cards de MR com ponto de estado, `!iid`, badge Draft, branches `origem → destino`, tempo relativo, título, avatar/@autor e `Open ↗`; header com marca `!`, pill de contagem, linha do projeto e botão de refresh com spinner; skeleton, estado vazio e banner de erro. O serviço ganhou `GET /mrs` com JSON estruturado para o painel (mesmo cache/resolução do `/status`), com testes (25 no total). Validado ao vivo em `workplanner-manager-frontend` com o MR `!12` (painel e seção do Work Status em inglês); screenshots atualizados `docs/images/rail-panel.png` e `docs/images/work-status-mr.png`.

Ações e badge maior (2026-12-21): pill de contagem do cabeçalho do painel maior e com preenchimento sólido (`--oc-primary`/`--oc-primary-fg`); o ponto do ícone da rail continua fixo pelo host (sem API de tamanho/cor). Cada card ganhou barra de ações: `Ask agent` (`host.compose` com prompt de review), `Attach` (`host.attach`, `kind: "pull"`, branches origem/base), `Copy link` e `Copy branch` (`host.writeClipboard`) com toast. Validado ao vivo em `workplanner-manager-frontend` (`!12`): todos os botões presentes no snapshot e `Copy link` exibiu toast `MR link copied`; screenshot atualizado em `docs/images/rail-panel.png`; `npm run check` verde (25 testes).

Notificações de novos MRs (2026-12-21): o manifest ganhou `contributes.capabilities: ["notify"]`, `service.provides: ["opencode"]` e `service.keepRunning: true`, e uma seção de settings **Notifications** (`notify-scope`: `all` | `running` | `off`; `notify-interval`: 1 | 2 | 5 | 10 min, default `all`/2). O serviço mantém um heartbeat de 30 s que relê as settings e, quando o intervalo vence, faz `POST /check`: lista diretórios via `/api/project` (todos os projetos registrados) ou `/api/session/active` (sessões rodando) usando o acesso read-only do OpenCode, resolve os remotes compatíveis com o host GitLab, busca os 20 MRs abertos mais novos (`order_by=created_at`) por projeto com concorrência 4, compara os `iid` com o estado persistido em `watch-state.json` (atômico, modo 600) e envia `serviceHost.notify` (limites 120/500/128) agrupando por projeto (até 5 alertas por ciclo: 4 projetos + 1 agregado; `tag` por projeto; repetição substitui o alerta anterior). A primeira leitura de cada projeto é baseline silencioso; MRs abertos depois disso (inclusive criados com o app fechado) geram alerta no próximo ciclo. O endpoint `POST /check` expõe `WatchCheckResult` para diagnóstico e a rota `/mrs` do painel não mudou. Validado ao vivo no OpenChamber 2.11.1: capabilities `["notify","service","opencode"]` aprovadas via `/api/guests/gitlab-mr/capabilities`, `notify-enabled: true`, `/check` real respondeu `watched: 34, baselined: 0` usando o OpenCode do host, estado gravado em `.config/openchamber/guest-data/gitlab-mr/watch-state.json`; zerando `lastIid` de `desenvolvimento/workplanner-manager-frontend`, o `/check` detectou o MR `!12` e devolveu `notifications[0].delivered: true` (`New merge request !12 in desenvolvimento/workplanner-manager-frontend`, tag `gitlab-mr:desenvolvimento/workplanner-manager-frontend`), voltando o estado para `lastIid: 12`. Com reload da extensão e estado zerado, o `keepRunning` executou o ciclo sozinho em ~3 s e regravou `lastIid: 12` sem chamada manual. `npm run check` verde (36 testes: notificações/agrupamento/limites, estado persistido/sanitizado, cliente OpenCode, `/check` baseline/novo/erros/off/not-configured, agendador com relógio simulado start/intervalo/stop).

Memória (2026-12-21): medição dos serviços locais em execução mostrou ~138,6 MB WS / 66,1 MB privados para `gitlab-mr` (`keepRunning`), ~86,8 MB WS / 78,2 MB privados para `token-meter` e ~132 MB transitórios para `resource-monitor` (sem `keepRunning`, parou após ociosidade). Documentado em `docs/uso-de-memoria.md` (medição reproduzível, opções de redução por extensão e tradeoff entre `keepRunning`/notificações em background vs. serviço ocioso). Nenhum código alterado para modo econômico.

Escopos de exibição (2026-12-22): nova seção de settings **Merge requests** com `display-scope` (`current` | `running` | `recent` padrão | `all`) e `display-recent-hours` (1/24/72/168, padrão 24). `/mrs` passou a devolver `{ ok, scope, projects: [{ project, mrs, total }], checked, total, warnings }` (mantendo erro `{ok:false,message,kind}`), com busca concorrente (4) por projeto, cache de 30 s no modo multi, até 50 projetos, dedupe por projeto GitLab, avisos de falhas parciais e fallback para o projeto atual se o OpenCode falhar. `/status` virou `GuestStatusView` multi projeto (linhas ordenadas por `updated_at`, `!iid · <projeto-curto>`, ids únicos por hash do projeto, resumo `N open · M projects`, notas de escopo/avisos). O painel ganhou grupos por projeto com cabeçalho/contagem, linha de escopo (`N projects · running/recent sessions/all projects`) e faixa de avisos, funcionando sem `directory` nos escopos multi. OpenCode read-only passou a usar `/api/project`, `/api/session/active`, `/api/session/<id>` e `/api/session?limit=500` (apenas diretório e `time.updated`; sessões arquivadas ignoradas); `running` no monitor de notificações também resolve detalhes das sessões ativas. Validado ao vivo: recent `checked: 6, total: 7` (manager-frontend 3, collection-backend 1, manager-backend 3), running `1 project · running sessions` (vazio), all `checked: 30, total: 8`, current em `workplanner-manager-frontend` `checked: 1, total: 3`; Work Status real `7 open · 6 projects`; settings UI confirmou os comboboxes e os quatro valores. `npm run check` verde (45 testes) e screenshot multi em `docs/images/rail-panel.png`.

Botão **Open session** (2026-12-22): `/mrs` passou a devolver `directories` locais por projeto (incluindo worktrees); o painel ganhou `panel/session-target.ts` (`directoryKey`/`pickSessionTarget`) e a capability `sessions` no manifest (`contributes.capabilities: ["notify","sessions"]`). Para cada grupo com MRs, o painel casa os diretórios com `host.listProjects()` (e `host.listWorktrees()` quando necessário), lê `host.listSessions(projectId)` e escolhe a sessão raiz não arquivada ativa mais recente (`running`/`retrying`/`waiting-permission`/`waiting-question`) ou, sem ativa, a raiz mais recente; o botão `Open session` chama `host.openSession(id)` (título no tooltip com título da sessão e se é ativa/última). Sem capability aprovada ou sem sessão, o botão é omitido sem quebrar o painel. Validado ao vivo após conceder `sessions` (`granted` com service/notify/opencode/sessions): botões presentes nos cards e clique no card de `desenvolvimento/workplanner-manager-frontend` fechou o painel e trocou a aba ativa para a sessão `Chamado vinculado ao usuário` do projeto (`C:/Projetos/Worktrees/workplanner-manager-frontend/paginacao-30`). `npm run check` verde (50 testes, incluindo `panel/session-target.test.ts`); screenshot atualizado em `docs/images/rail-panel.png`.

Ajustes de UI do painel (2026-12-22): `Session` e `Browse` viraram botões com ícone à direita de `@autor` na linha do autor (ordem `Session` → `Browse`); clique no card (topo/título/área não-botão) passou a chamar `Ask agent` (`host.compose` com prompt padrão de review contendo `Review merge request !iid: título`, `Project`, `Author`, `URL`, `Branches` e a instrução `Analyze the changes in this merge request, highlight potential risks or issues, and suggest improvements.`, com toast `Prompt added to chat`); validado ao vivo no composer (`Project: desenvolvimento/workplanner-manager-frontend`, `Author: @root`, `URL`, `Branches` e instrução presentes), enquanto `Browse` chama `host.openUrl` e em seguida `host.openSurface('plugin:gitlab-mr')` para manter o painel da extensão ativo quando o host redireciona URLs de MR para o painel Git interno (validado ao vivo: clique no card preencheu o composer; clique em `Browse` abriu no navegador e o painel permaneceu em `GitLab MRs`); `Copy branch` removido; `Ask agent`, `Attach` e `Copy link` ficaram na barra inferior; `Refresh` virou botão quadrado (30×30 com borda/fundo). O botão `Settings` (ícone de engrenagem à esquerda do `Refresh`) deixou de abrir URL/navegador: alterna para a tela interna de settings dentro do painel (`Back`), com campos espelho do manifest (`panel/settings-schema.ts`), `GET /settings` no serviço (públicos + `tokenConfigured`, sem segredo) e `POST /settings` que o serviço encaminha para `PATCH /api/guests/gitlab-mr/settings` no host usando o `origin` do app enviado pelo painel (validado http/https sem credenciais/path/query/hash; fallback para origem de `OPENCHAMBER_HOST_CALLBACK_URL`). Escolhas de exibição limpam o cache e recarregam; polling pausa com settings aberta. Live: botão `Back` com ícone de seta e `min-width: 68px`/padding 9px conferido em `docs/images/settings-panel.png`; banners de erro/configuração e erro de salvamento em settings ganharam ação `Copy Text` (copia body do banner/status via `host.writeClipboard` e mostra toast `Message copied`; validado ao vivo com host inválido temporário, restaurado em seguida); engrenagem abriu a tela inline com os 6 campos e valores atuais; `Recent session window → Last 3 days` mostrou `Saved` e persistiu `display-recent-hours: 72` no `guest-auth.json` (restaurado para `24`); `Back` voltou à lista; `Session`/`Browse` alinhados à direita de `@root` conferidos em screenshot (`docs/images/rail-panel.png`); `npm run check` verde (53 testes).

Auditoria de segurança (2026-12-22): adicionados `redirect: 'error'` nos fetches outbound (GitLab/OpenCode/settings), bearer em tempo constante, `nosniff`, logs só com tipo do erro, origem `http` do painel restrita a loopback (`https` sem credenciais/path/query/hash), erro de settings sem ler corpo do host, `web_url` sem credenciais, `publicSettingsSnapshot` no painel, diretório de estado `0700`; testes de origem/erro/log/redirect/URL/snapshot; `npm run check` verde (56 testes). Relatório completo em `docs/auditoria-seguranca.md`; risco residual fica no armazenamento do host/SO (token em `guest-auth.json`) e na fronteira de confiança do OpenChamber, não no código da extensão.

Pendente/limitações conhecidas: tela de settings do painel depende do `origin` do app estar disponível no iframe (desktop/web app); se não estiver, o fallback pelo callback port pode falhar com 404 e aparece `Could not save: Host answered HTTP 404.`. Salvar token usa o `PATCH` local do host via loopback; o token continua secreto no host, nunca retornando ao frame (`secretsSet`/`tokenConfigured` apenas). Seção `source` limita a 16 linhas (15 MRs + nota), um host por vez, apenas MRs abertos; notificações começam silenciadas em Settings → Notifications, cobrem até 20 MRs mais novos por projeto/ciclo e no máximo 5 alertas por ciclo, não armazenam histórico de eventos, e o clique é controlado pelo host (não abre o MR diretamente); ícone/estado vazio e Work Status em versões anteriores a 2.11.1 não foram testados (a manifest exige >=2.11.1). O serviço `resource-monitor` serviu de prova de que a rota `GET /status` usa query string para `locale`; `directory`/`sessionId` seguem o mesmo caminho.

## Fontes

- SDK 2.11.1 `GUEST_SERVICES.md` (§notify, §keepRunning, §sessionEvents, §OpenCode access) e `API.md` (`host.notify`, `service.provides`, `service.keepRunning`) — https://unpkg.com/@openchamber/sdk@2.11.1/GUEST_SERVICES.md , https://unpkg.com/@openchamber/sdk@2.11.1/API.md
- OpenChamber guest notifications (`/api/guests/:id/notify-enabled`, capabilities `notify`/`opencode`) — rotas do host local 2.11.1 verificadas via API em execução

- Build an extension — https://docs.openchamber.dev/sdk/
- Host API — https://docs.openchamber.dev/sdk/host/
- SDK 2.11.1 `API.md` — https://unpkg.com/@openchamber/sdk@2.11.1/API.md
- SDK 2.11.1 `GUEST_SERVICES.md` — https://unpkg.com/@openchamber/sdk@2.11.1/GUEST_SERVICES.md
- SDK 2.11.1 tipos — https://unpkg.com/@openchamber/sdk@2.11.1/dist/status-view.d.ts , `service-host.d.ts`
- GitLab Merge requests API — https://docs.gitlab.com/api/merge_requests/
- GitLab REST authentication — https://docs.gitlab.com/api/rest/authentication/
- Extensões locais usadas como referência: `gitlab-pipelines-for-openchamber` (`docs/research/openchamber-extension-research.md`, `panel/project-resolver.ts`, `service/main.ts`), `resource-monitor` (`src/service/main.ts`, `package.json`), `openchamber-git-projects-status`.
