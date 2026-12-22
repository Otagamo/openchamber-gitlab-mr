# GitLab MRs for OpenChamber

Extensão do OpenChamber que mostra, no **Work Status** da sessão, os **merge requests abertos** do projeto GitLab associado ao diretório da sessão.

A seção do Work Status é desenhada pelo próprio OpenChamber (`statusSection.source`) e há também um **ícone GitLab MRs no menu lateral (rail)** que abre um painel com a mesma lista e links clicáveis para abrir cada MR no GitLab. Tudo é alimentado por um único serviço local (`contributes.service`) que fala com a API v4 do GitLab.

<img src="docs/images/work-status-mr.png" alt="A seção Merge requests no Work Status do OpenChamber mostrando um MR aberto com link para o GitLab" width="640">
<img src="docs/images/rail-panel.png" alt="O painel GitLab MRs no menu lateral do OpenChamber listando o merge request aberto" width="480">

## O que faz

- Resolve o remote Git do projeto aberto: prefere um remote cujo host seja o GitLab configurado (útil em repos com `origin` no GitHub + remote `gitlab`), depois o `origin`, depois `upstream`, depois o primeiro.
- Suporta remotes HTTPS, SSH (`git@host:grupo/projeto.git` e `ssh://...`), subgrupos e worktrees linkados.
- Lista `state=opened&scope=all` ordenados por `updated_at`, até 15 linhas na seção do Work Status (limite nativo de 16 linhas; mostra `+N` quando há mais e um resumo no cabeçalho recolhido). No painel da rail os MRs aparecem em cards próprios (`GET /mrs`), atualizam a cada 10 s e o clique no card abre o MR via `host.openUrl`.
- Linha do MR: `!iid`, branch de origem, chip com o título que abre o MR no GitLab, selo `Draft` quando rascunho e tooltip com autor e branches.
- Ícone `git-pull-request` no menu lateral. O painel chama `host.setBadge(count)` com o número de MRs abertos (0–999; `null` quando zero/erro). **Limitação do OpenChamber 2.11.1:** essa API desenha só um **ponto** fixo (≈6 px) no ícone e coloca a contagem no tooltip/`aria-label` (`GitLab MRs, 1 item`) — o tamanho/cor desse ponto são do host e não há API para aumentá-lo nem para desenhar um número sobre o ícone; o ponto ainda fica oculto enquanto o painel está aberto e o estado é só em memória. Como contador visível, o painel mostra uma pill sólida e maior com o número ao lado de `GitLab MRs` e o resumo `N open · …`; a seção recolhida do Work Status mostra o mesmo resumo. Não há API para atualização contínua com o painel fechado.
- **Ações do card (além do clique que abre o MR):** `Ask agent` (`host.compose` coloca no input do chat um prompt de review com título, URL e branches do MR), `Attach` (`host.attach` adiciona o MR como chip `kind: "pull"` no composer), `Copy link` e `Copy branch` (`host.writeClipboard`), com toast de sucesso/erro.
- **Notificação de novos MRs (background):** o serviço roda sempre com o OpenChamber (`service.keepRunning: true`) e verifica periodicamente os projetos monitorados, mesmo sem painel aberto. Em cada ciclo consulta os MRs abertos (`order_by=created_at`, 20 mais novos por projeto), compara os `iid` com o último visto salvo em `watch-state.json` no diretório de dados da extensão (`OPENCHAMBER_SERVICE_DATA_DIR`) e envia `serviceHost.notify` para cada projeto com MR novo (`tag` por projeto; até 5 notificações por ciclo, uma por projeto e uma agregada para os demais). O primeiro ciclo de cada projeto é **silencioso** (baseline): só MRs abertos depois disso notificam. Projetos monitorados: configuração **Projects to watch** (`all` = todos os projetos registrados via API read-only do OpenCode `/api/project`, `running` = projetos com sessões ativas via `/api/session/active`, `off` = desliga) e **Check interval** (1, 2, 5 ou 10 minutos; padrão 2 min). O serviço usa o papel read-only `opencode` do host apenas para ler essas duas listas de diretórios; nunca lê mensagens nem prompts, e se o OpenCode estiver indisponível cai para os últimos diretórios vistos pelo painel/Work Status.
- Botão **Refresh** (controle do Work Status) limpa o cache e relê; cache padrão de 10 s para não consultar o GitLab a cada polling de 5 s.
- Interface da extensão em **inglês** (painel, Work Status, notas de erro/config, resumo e descrições das settings).
- Erros viram notas curtas no painel: sem host/token, host inválido, remote de outro host, projeto não-Git, 401/403/404/429/5xx e falha de rede, sem expor o token.

## Requisitos

- OpenChamber **2.11.1 ou mais recente** (a seção `source` desenhada pelo app foi validada em 2.11.1; instalado e validado em 2.11.1 desktop).
- Node.js ≥ 22 para desenvolver/testar (o serviço usa `fetch` e `AbortSignal.timeout`; roda no runtime Node do host).
- Um token GitLab com escopo **`read_api`** no host configurado.

## Instalar

1. Em **Settings → Extensions**, adicionar a pasta absoluta deste repositório (ou a URL git, com o `service/main.js` já commitado) em **Folder, ZIP, or URL** → **Add**.
2. Aprovar as permissões pedidas no diálogo: **Run a local service** (inclui manter o serviço rodando em background para notificações), **Send notifications** (`notify`) e a leitura read-only do OpenCode usada só para listar diretórios de projetos/sessões (`opencode`).
3. Em **Settings → Extensions → GitLab MRs**, preencher **GitLab host** (ex.: `gitlab.com`, `gitlab.wefor.com.br`) e **Access token (read_api)**. Em **Notifications**, escolher **Projects to watch** (`All registered projects`, `Projects with running sessions` ou `Off`) e **Check interval** (1/2/5/10 min).
   - Em **Settings → Notifications**, habilitar **GitLab MRs** (extensões começam silenciadas; sem isso o serviço continua monitorando e atualizando o estado, mas `notify` devolve `extension-disabled`).
   - O campo de token é secreto: fica em `guest-auth.json` do OpenChamber e é lido apenas pelo serviço via `readSettings()`; nunca chega ao frame/página.
4. Abrir uma sessão de um projeto GitLab e ativar o Work Status; a seção **Merge requests** aparece. Sem projeto aberto ela não é exibida (`requiresProject: true`).

O host configurado é único por instalação: remotes de outro host mostram uma nota para ajustar o Settings (uma instância do OpenChamber com projetos em dois GitLabs usa o host atual por vez).

## Arquitetura

```
Sessão/Work Status ──(GET /status?directory=…&sessionId=…&locale=…)──► service/main.js
                                                                          ├─ readSettings(): host + token secreto
                                                                          ├─ .git/config → remote do host → projeto
                                                                          └─ GET https://{host}/api/v4/projects/{path}/merge_requests
                                                                          ◄── GuestStatusView (linhas nativas)
```

- `service/main.ts` — shell HTTP em `127.0.0.1:$OPENCHAMBER_SERVICE_PORT`, valida `Authorization: Bearer $OPENCHAMBER_SERVICE_TOKEN` em todas as rotas (inclusive `/health`), monta o serviço real com `createServiceHost({ env: process.env })`.
- `service/app.ts` — rotas `/health`, `/status` (visão `GuestStatusView` do Work Status; GET lê `directory`/`locale`; POST aceita `{ "id": "refresh" }`), `/mrs` (JSON estruturado `{ ok, project, mrs, total } | { ok:false, message, kind }` para o painel) e `POST /check` (executa um ciclo de monitoramento agora e devolve `WatchCheckResult` com `watched`, `baselined`, `newMergeRequests`, `notifications` e `errors`), validação/normalização do host, escolha do remote compatível, cache e mapeamento de erros em inglês. O `startWatching()` agendado pelo serviço usa heartbeat de 30 s para reler as settings e rodar o ciclo quando o intervalo configurado vence; `stopWatching()` limpa o timer no shutdown.
- `service/notifications.ts` — parse das settings de monitoramento, estado persistido e sanitizado (`watch-state.json` atômico com permissão 600), store em memória para testes e construção das notificações agrupadas por projeto (limites do host: título 120, corpo 500, tag 128).
- `service/opencode.ts` — cliente read-only dos endpoints `/api/project` e `/api/session/active` via `OPENCHAMBER_OPENCODE_URL`/`OPENCHAMBER_SERVICE_TOKEN`, com extração defensiva de diretórios e falha explícita.
- `service/git-remote.ts` — leitura de `.git/config` (diretório, arquivo de worktree linkado) e parsing de remotes; funções puras testáveis.
- `service/gitlab.ts` — cliente da API v4 do GitLab (`PRIVATE-TOKEN`, timeout 10 s, sanitização dos campos e mensagens de erro).
- `service/status-view.ts` — monta `GuestStatusView` dentro dos limites do schema.
- `panel/index.html` + `panel/main.ts` (+ bundle IIFE `panel/main.js`) — painel do ícone na rail, com visual próprio usando os tokens de tema do host (`--oc-*`): marca `!`, título + pill de contagem, linha do projeto, cards de MR (ponto de estado, `!iid`, badge Draft, branches origem → destino, tempo relativo, título, avatar/@autor e `Open ↗` no hover/clique via `host.openUrl`), estados de skeleton/empty/banner, botão de refresh com spinner e polling de 10 s. Consome `GET /mrs` (e `POST /status {id:"refresh"}`) via `host.serviceRequest`; o ícone no menu lateral só existe por causa de `contributes.panel.entry`.

`service/main.js` e `panel/main.js` são bundles gerados (`npm run build`) e devem ser commitados; o OpenChamber nunca compila extensões.

## Desenvolvimento

```sh
npm install
npm run check     # typecheck + build + testes (node --test)
npm run test      # testes unitários e HTTP com servidor real em loopback
npm run build     # gera service/main.js e panel/main.js
```

Testes (36) cobrem: parsing de remotes e worktrees, escolha de remote pelo host, cliente GitLab (sucesso, erros HTTP, JSON inválido, timeout, rede, `order_by=created_at` no polling) sem vazar token, `GuestStatusView` validada pelo `guestStatusViewSchema` do SDK 2.11.1, manifest validado por `parseManifestJson` (inclui `panel.entry`, `statusSection.source`, `service.provides: ["opencode"]`, `keepRunning`, capability `notify` e settings de notificações), parsing/limites de notificações, persistência/sanitização do estado, cliente OpenCode, e um servidor HTTP real (auth, health, config, cache, refresh, `/mrs`, `/check` baseline/novos/erros, `POST /check` inválido) além do agendador `keepRunning` (disparo imediato no start, novo ciclo após avançar o relógio e parada ao `stopWatching`).

Validação ao vivo no OpenChamber **2.11.1**: manifest atualizado detectou capabilities pedidas `["notify","service","opencode"]`; aprovadas via `/api/guests/gitlab-mr/capabilities` e notificações habilitadas via `/notify-enabled`; `POST /service/request /check` retornou `watched: 34, baselined: 0` usando `/api/project` real do OpenCode; estado persistido em `.config/openchamber/guest-data/gitlab-mr/watch-state.json`. Com o `lastIid` de `desenvolvimento/workplanner-manager-frontend` zerado, `/check` detectou o MR `!12` e devolveu `notifications[0].delivered: true` com título `New merge request !12 in desenvolvimento/workplanner-manager-frontend`; o estado voltou para `lastIid: 12`. Reiniciando a extensão com o estado zerado, o `keepRunning` rodou o ciclo automaticamente em ~3 s sem chamada manual e regravou `lastIid: 12` (mtime do arquivo atualizado).

Após editar `service/` ou `panel/`, rode `npm run build`; para mudanças no manifest, desabilite/habilite a extensão em **Settings → Extensions** (ou recarregue o painel para mudanças só do painel). O serviço é um processo de longa duração: após mudar `service/`, desabilite/habilite a extensão ou reinicie o OpenChamber.

## Uso de memória

O maior custo de RAM é o processo do serviço local (`OpenChamber Extension.exe` por extensão), não o bundle/bundle de UI. Medição real no OpenChamber 2.11.1 (2026-12-21): `gitlab-mr` com `keepRunning: true` ≈ **138,6 MB WS / 66,1 MB privado** ocioso; `token-meter` (também `keepRunning`) ≈ **86,8 MB WS / 78,2 MB privado**; `resource-monitor` (sem `keepRunning`) chegou a ~132 MB e parou sozinho após ~10 min ociosos. Como reduzir: desabilitar extensões sem uso, remover `keepRunning` de quem não precisa de background, reduzir polling/consolidar serviços e manter caches/bundles pequenos. Nesta extensão, remover `keepRunning` libera o processo ocioso mas desliga notificações com painel fechado; o host não permite alternar `keepRunning` por setting. Detalhes, comandos de medição, tradeoffs e limitações em [docs/uso-de-memoria.md](docs/uso-de-memoria.md).

## Segurança

- Somente `GET` na API do GitLab; nenhuma escrita/label/comentário é feita.
- O serviço só fala com `https://{host}` configurado nas settings; o host do remote é comparado ao host configurado antes de qualquer chamada.
- O token secreto fica apenas no host e no processo do serviço, nunca em resposta/log da extensão; o serviço só escuta em loopback e exige o bearer emitido pelo OpenChamber.
- O serviço lê o `.git/config` dos diretórios monitorados para resolver o remote compatível; o estado em `watch-state.json` guarda só chave do projeto e último `iid` visto, sem tokens nem conteúdo de MRs.
- A integração OpenCode é um cliente read-only chamando apenas `/api/project` e `/api/session/active`, com o bearer de serviço fornecido pelo host; não chama endpoints de mensagens.

## Limitações

- A seção `source` do Work Status mostra no máximo 16 linhas por leitura (15 MRs + eventual nota de "+N"). Para listas com busca/paginação/filtros, o próximo passo é adicionar um painel/entry usando o mesmo serviço.
- Host GitLab único por vez; sem seleção de token por host.
- Apenas MRs abertos (`state=opened`), do projeto do remote; sem filtro por branch da sessão nem MRs fechados/mergeados.
- `requiresProject` e o índice do Work Status foram conferidos no OpenChamber 2.11.1; versões anteriores não carregam a seção `source`.
- O badge do ícone na rail (`host.setBadge`) é um ponto visual + contagem no tooltip/aria-label; o OpenChamber 2.11.1 não suporta um contador numérico visível sobre o ícone.
- Notificações de novos MRs: extensões começam silenciadas em Settings → Notifications; o monitoramento só cobre MRs abertos (`iid` novo; edição/comentário/merge não gera alerta), consulta até 20 MRs mais novos por projeto por ciclo, envia no máximo 5 notificações por ciclo e não guarda histórico de eventos (no ciclo seguinte detecta os MRs abertos com `iid` maior que o último visto, inclusive os criados enquanto o OpenChamber estava fechado). A primeira leitura de cada projeto é baseline silencioso; sem `opencode`/diretórios disponíveis o monitor usa os últimos diretórios vistos pelo painel/Work Status. A notificação do host é só título/corpo/tag (o host prefixa o nome da extensão); o clique é tratado pelo host e não abre o MR diretamente — o texto traz projeto, `!iid` e título.
- O serviço usa `keepRunning`: se o OpenChamber for desligado e reaberto, o primeiro ciclo após reabrir compara com o estado salvo e pode notificar MRs abertos enquanto estava fechado (se o `iid` for maior que o último visto).

## Licença

MIT.
