# GitLab MRs for OpenChamber

Extensão do OpenChamber que mostra, no **Work Status** da sessão, os **merge requests abertos** dos projetos GitLab configurados — projeto atual, projetos com sessões em execução, projetos com sessões recentes ou todos os projetos registrados.

A seção do Work Status é desenhada pelo próprio OpenChamber (`statusSection.source`) e há também um **ícone GitLab MRs no menu lateral (rail)** que abre um painel com a mesma lista (agrupada por projeto) e links clicáveis para abrir cada MR no GitLab. Tudo é alimentado por um único serviço local (`contributes.service`) que fala com a API v4 do GitLab e lê metadados de projetos/sessões pelo papel read-only `opencode` do host.

<img src="docs/images/work-status-mr.png" alt="A seção Merge requests no Work Status do OpenChamber mostrando um MR aberto com link para o GitLab" width="640">
<img src="docs/images/rail-panel.png" alt="O painel GitLab MRs no menu lateral do OpenChamber agrupado por projeto com escopo configurável" width="480">

## O que faz

- **Escopo de exibição configurável** em **Settings → Extensions → GitLab MRs → Merge requests → Projects shown**:
  - `Current project only` (`current`): apenas o projeto da sessão atual.
  - `Projects with running sessions` (`running`): diretórios de sessões rodando agora (`/api/session/active` + detalhe de cada sessão).
  - `Projects with recent sessions` (`recent`, **padrão**): projeto atual + sessões atualizadas na janela configurada em `Recent session window` (`Last hour`, `Last 24 hours` padrão, `Last 3 days`, `Last 7 days`).
  - `All registered projects` (`all`): todos os projetos registrados no OpenCode (`/api/project`).
  - Apenas projetos cujo remote aponta para o host GitLab configurado entram; os demais são ignorados. Cada leitura considera no máximo 50 projetos distintos (cache de 30 s por projeto no modo multi; `current` continua com cache de 10 s). Se o OpenCode falhar nesses escopos, cai para o projeto atual/diretórios já vistos e devolve um aviso.
- Resolve o remote Git de cada projeto: prefere um remote cujo host seja o GitLab configurado (útil em repos com `origin` no GitHub + remote `gitlab`), depois o `origin`, depois `upstream`, depois o primeiro.
- Suporta remotes HTTPS, SSH (`git@host:grupo/projeto.git` e `ssh://...`), subgrupos e worktrees linkados; projetos repetidos (worktrees/subpastas) são deduplicados pelo mesmo projeto GitLab.
- Lista `state=opened&scope=all` ordenados por `updated_at`, até 15 linhas na seção do Work Status (limite nativo de 16 linhas; no modo multi os MRs são ordenados por atualização global, cada linha leva `!iid · <nome-curto-do-projeto>`, há aviso de projetos com falha e o resumo vira `N open · M projects`). No painel da rail os MRs aparecem em cards agrupados por projeto (`GET /mrs`), atualizam a cada 10 s e o clique no card abre o MR via `host.openUrl`.
- Linha do MR: `!iid`, branch de origem (ou nome curto do projeto no modo multi), chip com o título que abre o MR no GitLab, selo `Draft` quando rascunho e tooltip com projeto, autor e branches.
- Ícone `git-pull-request` no menu lateral. O painel chama `host.setBadge(count)` com o número de MRs abertos (0–999; `null` quando zero/erro). **Limitação do OpenChamber 2.11.1:** essa API desenha só um **ponto** fixo (≈6 px) no ícone e coloca a contagem no tooltip/`aria-label` (`GitLab MRs, 1 item`) — o tamanho/cor desse ponto são do host e não há API para aumentá-lo nem para desenhar um número sobre o ícone; o ponto ainda fica oculto enquanto o painel está aberto e o estado é só em memória. Como contador visível, o painel mostra uma pill sólida e maior com o número ao lado de `GitLab MRs` e o resumo `N open · …`; a seção recolhida do Work Status mostra o mesmo resumo. Não há API para atualização contínua com o painel fechado.
- **Ações do card (além do clique que abre o MR):** `Open session` (quando o projeto tem sessão conhecida no host, chama `host.openSession` e troca o OpenChamber para a sessão do projeto referenciado, fechando o painel; prefere a sessão raiz não arquivada ativa — `activity` `running`/`retrying`/`waiting-permission`/`waiting-question` — mais recente, senão a raiz mais recente; tooltip mostra título e se é ativa/última; usa a capability `sessions` e os `directories` locais devolvidos em `/mrs`, inclusive worktrees; sem sessão ou sem capability aprovada o botão não aparece), `Ask agent` (`host.compose` coloca no input do chat um prompt de review com título, URL e branches do MR), `Attach` (`host.attach` adiciona o MR como chip `kind: "pull"` no composer), `Copy link` e `Copy branch` (`host.writeClipboard`), com toast de sucesso/erro.
- **Notificação de novos MRs (background):** o serviço roda sempre com o OpenChamber (`service.keepRunning: true`) e verifica periodicamente os projetos monitorados, mesmo sem painel aberto. Em cada ciclo consulta os MRs abertos (`order_by=created_at`, 20 mais novos por projeto), compara os `iid` com o último visto salvo em `watch-state.json` no diretório de dados da extensão (`OPENCHAMBER_SERVICE_DATA_DIR`) e envia `serviceHost.notify` para cada projeto com MR novo (`tag` por projeto; até 5 notificações por ciclo, uma por projeto e uma agregada para os demais). O primeiro ciclo de cada projeto é **silencioso** (baseline): só MRs abertos depois disso notificam. Projetos monitorados: configuração **Projects to watch** (`all` = todos os projetos registrados via API read-only do OpenCode `/api/project`, `running` = projetos com sessões ativas via `/api/session/active` + detalhe das sessões, `off` = desliga) e **Check interval** (1, 2, 5 ou 10 minutos; padrão 2 min). O serviço usa o papel read-only `opencode` do host apenas para ler diretórios e horários de projetos/sessões; nunca lê mensagens nem prompts, e se o OpenCode estiver indisponível cai para os últimos diretórios vistos pelo painel/Work Status.
- Botão **Refresh** (controle do Work Status) limpa o cache e relê; cache padrão de 10 s para não consultar o GitLab a cada polling de 5 s.
- Interface da extensão em **inglês** (painel, Work Status, notas de erro/config, resumo e descrições das settings).
- Erros viram notas curtas no painel: sem host/token, host inválido, remote de outro host, projeto não-Git, 401/403/404/429/5xx e falha de rede, sem expor o token.

## Requisitos

- OpenChamber **2.11.1 ou mais recente** (a seção `source` desenhada pelo app foi validada em 2.11.1; instalado e validado em 2.11.1 desktop).
- Node.js ≥ 22 para desenvolver/testar (o serviço usa `fetch` e `AbortSignal.timeout`; roda no runtime Node do host).
- Um token GitLab com escopo **`read_api`** no host configurado.

## Instalar

1. Em **Settings → Extensions**, adicionar a pasta absoluta deste repositório (ou a URL git, com o `service/main.js` já commitado) em **Folder, ZIP, or URL** → **Add**.
2. Aprovar as permissões pedidas no diálogo: **Run a local service** (inclui manter o serviço rodando em background para notificações), **Send notifications** (`notify`), **Session metadata** (`sessions`, usada pelo botão `Open session` para listar projetos/worktrees/sessões e abrir a sessão pelo host; sem ela o botão não aparece, o resto funciona) e a leitura read-only do OpenCode usada só para listar diretórios de projetos/sessões (`opencode`).
3. Em **Settings → Extensions → GitLab MRs**, preencher **GitLab host** (ex.: `gitlab.com`, `gitlab.wefor.com.br`) e **Access token (read_api)**. Em **Merge requests**, escolher **Projects shown** (`Current project only`, `Projects with running sessions`, `Projects with recent sessions` padrão ou `All registered projects`) e **Recent session window** (`Last hour`, `Last 24 hours` padrão, `Last 3 days`, `Last 7 days`). Em **Notifications**, escolher **Projects to watch** (`All registered projects`, `Projects with running sessions` ou `Off`) e **Check interval** (1/2/5/10 min).
   - Em **Settings → Notifications**, habilitar **GitLab MRs** (extensões começam silenciadas; sem isso o serviço continua monitorando e atualizando o estado, mas `notify` devolve `extension-disabled`).
   - O campo de token é secreto: fica em `guest-auth.json` do OpenChamber e é lido apenas pelo serviço via `readSettings()`; nunca chega ao frame/página.
4. Abrir uma sessão de um projeto GitLab e ativar o Work Status; a seção **Merge requests** aparece com os MRs do escopo configurado. Sem projeto aberto ela não é exibida (`requiresProject: true`), mas o painel da rail funciona mesmo na tela inicial quando o escopo usa sessões recentes/execução ou todos os projetos.

O host configurado é único por instalação: remotes de outro host mostram uma nota para ajustar o Settings (uma instância do OpenChamber com projetos em dois GitLabs usa o host atual por vez).

## Arquitetura

```
Sessão/Work Status ──(GET /status?directory=…&sessionId=…&locale=…)──► service/main.js
Painel da rail ──────(GET /mrs)─────────────────────────────────────────┘
                                                                          ├─ readSettings(): host + token secreto + escopo
                                                                          ├─ OpenCode read-only: /api/project, /api/session/active,
                                                                          │   /api/session/<id>, /api/session?limit=500 (diretório/horário)
                                                                          ├─ .git/config de cada diretório → remote do host → projeto
                                                                          └─ GET https://{host}/api/v4/projects/{path}/merge_requests (até 50)
                                                                          ◄── GuestStatusView (linhas nativas) / JSON agrupado por projeto
```

- `service/main.ts` — shell HTTP em `127.0.0.1:$OPENCHAMBER_SERVICE_PORT`, valida `Authorization: Bearer $OPENCHAMBER_SERVICE_TOKEN` em todas as rotas (inclusive `/health`), monta o serviço real com `createServiceHost({ env: process.env })`.
- `service/app.ts` — rotas `/health`, `/status` (visão `GuestStatusView` do Work Status; GET lê `directory`/`locale`; POST aceita `{ "id": "refresh" }`), `/mrs` (JSON estruturado `{ ok, scope, projects: [{ project, mrs, total, directories }], checked, total, warnings } | { ok:false, message, kind }` para o painel; `directories` são os caminhos locais resolvidos para o projeto, incluindo worktrees) e `POST /check` (executa um ciclo de monitoramento agora e devolve `WatchCheckResult` com `watched`, `baselined`, `newMergeRequests`, `notifications` e `errors`), `parseDisplayConfig`/escopos `current | running | recent | all`, resolução/deduplicação de projetos, concorrência 4 na busca GitLab, cache por projeto, avisos de falhas parciais, fallback para o projeto atual e mapeamento de erros em inglês. O `startWatching()` agendado pelo serviço usa heartbeat de 30 s para reler as settings e rodar o ciclo quando o intervalo configurado vence; `stopWatching()` limpa o timer no shutdown.
- `service/notifications.ts` — parse das settings de monitoramento, estado persistido e sanitizado (`watch-state.json` atômico com permissão 600), store em memória para testes e construção das notificações agrupadas por projeto (limites do host: título 120, corpo 500, tag 128).
- `service/opencode.ts` — cliente read-only dos endpoints `/api/project`, `/api/session/active`, `/api/session/<id>` e `/api/session?limit=500` via `OPENCHAMBER_OPENCODE_URL`/`OPENCHAMBER_SERVICE_TOKEN`, com extração defensiva de diretórios e horários (`location.directory`, `time.updated`), filtro por janela de recência, exclusão de sessões arquivadas e falha explícita.
- `service/git-remote.ts` — leitura de `.git/config` (diretório, arquivo de worktree linkado) e parsing de remotes; funções puras testáveis.
- `service/gitlab.ts` — cliente da API v4 do GitLab (`PRIVATE-TOKEN`, timeout 10 s, sanitização dos campos e mensagens de erro).
- `service/status-view.ts` — monta `GuestStatusView` dentro dos limites do schema para visão de um ou vários projetos (ids únicos por projeto, nome curto do projeto no rótulo multi projeto, ordenação por atualização, resumo `N open · M projects`, notas de vazio por escopo e de avisos).
- `panel/index.html` + `panel/main.ts` (+ `panel/session-target.ts` e bundle IIFE `panel/main.js`) — painel do ícone na rail, com visual próprio usando os tokens de tema do host (`--oc-*`): marca `!`, título + pill de contagem total, linha de escopo/projetos (`N projects · recent sessions`), grupos por projeto com cabeçalho (ícone, caminho completo do projeto com quebra de linha, contagem) e cards de MR (ponto de estado, `!iid`, badge Draft, branches origem → destino, tempo relativo, título, avatar/@autor e `Open ↗` no hover/clique via `host.openUrl`), faixa de avisos de falhas parciais, estados de skeleton/empty/banner por escopo, botão de refresh com spinner e polling de 10 s (funciona sem projeto selecionado nos escopos multi). Para cada grupo com MRs resolve o projeto local via `host.listProjects`/`listWorktrees`, escolhe a sessão com `pickSessionTarget` e oferece `Open session` (`host.openSession`) nos cards; erros de capability são silenciosos e o botão é omitido. Consome `GET /mrs` (e `POST /status {id:"refresh"}`) via `host.serviceRequest`; o ícone no menu lateral só existe por causa de `contributes.panel.entry`.

`service/main.js` e `panel/main.js` são bundles gerados (`npm run build`) e devem ser commitados; o OpenChamber nunca compila extensões.

## Desenvolvimento

```sh
npm install
npm run check     # typecheck + build + testes (node --test)
npm run test      # testes unitários e HTTP com servidor real em loopback
npm run build     # gera service/main.js e panel/main.js
```

Testes (50) cobrem: parsing de remotes e worktrees, escolha de remote pelo host, cliente GitLab (sucesso, erros HTTP, JSON inválido, timeout, rede, `order_by=created_at` no polling) sem vazar token, `GuestStatusView` validada pelo `guestStatusViewSchema` do SDK 2.11.1 (inclusive multi projeto, ordenação, ids únicos, notas por escopo e avisos), manifest validado por `parseManifestJson` (inclui `panel.entry`, `statusSection.source`, `service.provides: ["opencode"]`, `keepRunning`, capabilities `notify`/`sessions` e settings de escopo/notificações), parsing de `display-scope`/`display-recent-hours`, parsing/limites de notificações, persistência/sanitização do estado, cliente OpenCode (projetos, sessões recentes com janela/arquivadas, sessões ativas via detalhe, formatos `{data:[...]}`/`{data:{id:{type}}}`), servidor HTTP real (auth, health, config, cache, refresh, `/mrs` com `directories`, `/check`, escopos `recent`/`running`/`all`, dedupe de worktree, falhas parciais/fallback/OpenCode offline/vazio, `POST /check` inválido), agendador `keepRunning` e seleção de sessão (`directoryKey`/`pickSessionTarget`: atividade preferida, fallback, subagentes, arquivadas, título).

Validação ao vivo no OpenChamber **2.11.1**: manifest atualizado detectou capabilities pedidas `["notify","service","opencode"]`; aprovadas via `/api/guests/gitlab-mr/capabilities` e notificações habilitadas via `/notify-enabled`; `POST /service/request /check` retornou `watched: 34, baselined: 0` usando `/api/project` real do OpenCode; estado persistido em `.config/openchamber/guest-data/gitlab-mr/watch-state.json`. Com o `lastIid` de `desenvolvimento/workplanner-manager-frontend` zerado, `/check` detectou o MR `!12` e devolveu `notifications[0].delivered: true`; o estado voltou para `lastIid: 12` e, com reload da extensão, o `keepRunning` rodou sozinho em ~3 s. No escopo de exibição: **recent** (padrão) retornou `checked: 6, total: 7` com `desenvolvimento/workplanner-manager-frontend` (!14/!13/!12), `workplanner-collection-backend` (!21) e `workplanner-manager-backend` (!26/!25/!24); **running** mostrou `1 project · running sessions` e estado vazio; **all** retornou `checked: 30, total: 8`; **current** com `C:/Projetos/Github/workplanner-manager-frontend` retornou `scope: current, checked: 1, total: 3`; o Work Status real (GET `/status?directory=...`) devolveu `summary: "7 open · 6 projects"` com 7 linhas e notas de aviso vazias; na UI web o painel agrupado por projeto, os comboboxes de escopo/janela e os quatro escopos foram conferidos (screenshot multi em `docs/images/rail-panel.png`). Botão `Open session`: após conceder a capability `sessions` (`granted: ["service","notify","opencode","sessions"]`), os cards exibiram `Open session`; clicando no primeiro card do grupo `desenvolvimento/workplanner-manager-frontend` o painel fechou e a aba ativa mudou para a sessão `Chamado vinculado ao usuário` (arquivos em `C:/Projetos/Worktrees/workplanner-manager-frontend/paginacao-30`), confirmando a troca para a sessão do projeto referenciado.

Após editar `service/` ou `panel/`, rode `npm run build`; para mudanças no manifest, desabilite/habilite a extensão em **Settings → Extensions** (ou recarregue o painel para mudanças só do painel). O serviço é um processo de longa duração: após mudar `service/`, desabilite/habilite a extensão ou reinicie o OpenChamber.

## Uso de memória

O maior custo de RAM é o processo do serviço local (`OpenChamber Extension.exe` por extensão), não o bundle/bundle de UI. Medição real no OpenChamber 2.11.1 (2026-12-21): `gitlab-mr` com `keepRunning: true` ≈ **138,6 MB WS / 66,1 MB privado** ocioso; `token-meter` (também `keepRunning`) ≈ **86,8 MB WS / 78,2 MB privado**; `resource-monitor` (sem `keepRunning`) chegou a ~132 MB e parou sozinho após ~10 min ociosos. Como reduzir: desabilitar extensões sem uso, remover `keepRunning` de quem não precisa de background, reduzir polling/consolidar serviços e manter caches/bundles pequenos. Nesta extensão, remover `keepRunning` libera o processo ocioso mas desliga notificações com painel fechado; o host não permite alternar `keepRunning` por setting. Detalhes, comandos de medição, tradeoffs e limitações em [docs/uso-de-memoria.md](docs/uso-de-memoria.md).

## Segurança

- Somente `GET` na API do GitLab; nenhuma escrita/label/comentário é feita.
- O serviço só fala com `https://{host}` configurado nas settings; o host do remote é comparado ao host configurado antes de qualquer chamada.
- O token secreto fica apenas no host e no processo do serviço, nunca em resposta/log da extensão; o serviço só escuta em loopback e exige o bearer emitido pelo OpenChamber.
- O serviço lê o `.git/config` dos diretórios monitorados/selecionados para resolver o remote compatível; o estado em `watch-state.json` guarda só chave do projeto e último `iid` visto, sem tokens nem conteúdo de MRs.
- A integração OpenCode é um cliente read-only chamando `/api/project`, `/api/session/active`, `/api/session/<id>` e `/api/session?limit=500`, com o bearer de serviço fornecido pelo host; usa apenas diretório e horário de atualização das sessões e nunca chama endpoints de mensagens (`/message`).
- A capability `sessions` no painel dá acesso somente a metadados do host (`listProjects`, `listWorktrees`, `listSessions` — id, título, diretório, atividade, timestamps/parentId/arquivada) e à navegação `openSession(sessionId)`; não concede conteúdo de conversa nem arquivos.

## Limitações

- A seção `source` do Work Status mostra no máximo 16 linhas por leitura (15 MRs + eventual nota de "+N"), agora somando todos os projetos do escopo; o painel da rail mostra todos os cards agrupados (até 15 por projeto) com rolagem.
- Escopo multi busca no máximo 50 projetos GitLab distintos por leitura (`shortcut` no código) e consulta até as 500 sessões mais novas; recente usa a janela configurada (`display-recent-hours`), ordenada por `time.updated`. Projetos de outros hosts são ignorados silenciosamente (host GitLab único por vez) e falhas parciais viram avisos; sem OpenCode disponível cai para o projeto atual/diretórios já vistos.
- Multi projeto usa cache de 30 s por projeto (current mantém 10 s) para limitar chamadas à API GitLab durante os pollings de 5 s/10 s; **Refresh** limpa todo o cache.
- `Open session` só aparece quando o projeto do card tem alguma sessão conhecida no host e a capability `sessions` está aprovada; prefere a raiz ativa mais recente, senão a raiz não arquivada mais recente (subagentes só entram se não houver raiz), e a escolha é refeita a cada atualização do painel. Se `directories` incluir worktrees, o painel pode enumerar `listWorktrees` dos projetos para casar o caminho; em `all` com muitos grupos isso adiciona chamadas RPC locais (sem chamar GitLab).
- Host GitLab único por vez; sem seleção de token por host.
- Apenas MRs abertos (`state=opened`), de cada projeto do escopo; sem filtro por branch da sessão nem MRs fechados/mergeados.
- `requiresProject` e o índice do Work Status foram conferidos no OpenChamber 2.11.1; versões anteriores não carregam a seção `source`.
- O badge do ícone na rail (`host.setBadge`) é um ponto visual + contagem no tooltip/aria-label; o OpenChamber 2.11.1 não suporta um contador numérico visível sobre o ícone.
- Notificações de novos MRs: extensões começam silenciadas em Settings → Notifications; o monitoramento só cobre MRs abertos (`iid` novo; edição/comentário/merge não gera alerta), consulta até 20 MRs mais novos por projeto por ciclo, envia no máximo 5 notificações por ciclo e não guarda histórico de eventos (no ciclo seguinte detecta os MRs abertos com `iid` maior que o último visto, inclusive os criados enquanto o OpenChamber estava fechado). A primeira leitura de cada projeto é baseline silencioso; sem `opencode`/diretórios disponíveis o monitor usa os últimos diretórios vistos pelo painel/Work Status. A notificação do host é só título/corpo/tag (o host prefixa o nome da extensão); o clique é tratado pelo host e não abre o MR diretamente — o texto traz projeto, `!iid` e título.
- O serviço usa `keepRunning`: se o OpenChamber for desligado e reaberto, o primeiro ciclo após reabrir compara com o estado salvo e pode notificar MRs abertos enquanto estava fechado (se o `iid` for maior que o último visto).

## Licença

MIT.
