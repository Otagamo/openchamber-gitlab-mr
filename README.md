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
- Botão **Refresh** (controle do Work Status) limpa o cache e relê; cache padrão de 10 s para não consultar o GitLab a cada polling de 5 s.
- Interface da extensão em **inglês** (painel, Work Status, notas de erro/config, resumo e descrições das settings).
- Erros viram notas curtas no painel: sem host/token, host inválido, remote de outro host, projeto não-Git, 401/403/404/429/5xx e falha de rede, sem expor o token.

## Requisitos

- OpenChamber **2.11.1 ou mais recente** (a seção `source` desenhada pelo app foi validada em 2.11.1; instalado e validado em 2.11.1 desktop).
- Node.js ≥ 22 para desenvolver/testar (o serviço usa `fetch` e `AbortSignal.timeout`; roda no runtime Node do host).
- Um token GitLab com escopo **`read_api`** no host configurado.

## Instalar

1. Em **Settings → Extensions**, adicionar a pasta absoluta deste repositório (ou a URL git, com o `service/main.js` já commitado) em **Folder, ZIP, or URL** → **Add**.
2. Aprovar **Run a local service**.
3. Em **Settings → Extensions → GitLab MRs**, preencher **GitLab host** (ex.: `gitlab.com`, `gitlab.wefor.com.br`) e **Access token (read_api)**.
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
- `service/app.ts` — rotas `/health`, `/status` (visão `GuestStatusView` do Work Status; GET lê `directory`/`locale`; POST aceita `{ "id": "refresh" }`) e `/mrs` (JSON estruturado `{ ok, project, mrs, total } | { ok:false, message, kind }` para o painel), validação/normalização do host, escolha do remote compatível, cache e mapeamento de erros em inglês.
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
npm run build     # gera service/main.js
```

Testes cobrem: parsing de remotes e worktrees, escolha de remote pelo host, cliente GitLab (sucesso, erros HTTP, JSON inválido, timeout, rede) sem vazar token, `GuestStatusView` validada pelo `guestStatusViewSchema` do SDK 2.11.1, manifest validado por `parseManifestJson` (inclui `panel.entry` e `statusSection.source`), e um servidor HTTP real (auth, health, config, cache, refresh, POST inválido). O painel da rail foi validado ao vivo no OpenChamber 2.11.1 (botão "GitLab MRs" no rail, listando o MR `!6` de `desenvolvimento/workplanner-collection`).

Após editar `service/` ou `panel/`, rode `npm run build`; para mudanças no manifest, desabilite/habilite a extensão em **Settings → Extensions** (ou recarregue o painel para mudanças só do painel). O serviço é um processo de longa duração: após mudar `service/`, desabilite/habilite a extensão ou reinicie o OpenChamber.

## Segurança

- Somente `GET` na API do GitLab; nenhuma escrita/label/comentário é feita.
- O serviço só fala com `https://{host}` configurado nas settings; o host do remote é comparado ao host configurado antes de qualquer chamada.
- O token secreto fica apenas no host e no processo do serviço, nunca em resposta/log da extensão; o serviço só escuta em loopback e exige o bearer emitido pelo OpenChamber.
- O bundle não faz `exec` nem acessa a rede diretamente; apenas lê o `.git/config` do diretório da sessão.

## Limitações

- A seção `source` do Work Status mostra no máximo 16 linhas por leitura (15 MRs + eventual nota de "+N"). Para listas com busca/paginação/filtros, o próximo passo é adicionar um painel/entry usando o mesmo serviço.
- Host GitLab único por vez; sem seleção de token por host.
- Apenas MRs abertos (`state=opened`), do projeto do remote; sem filtro por branch da sessão nem MRs fechados/mergeados.
- `requiresProject` e o índice do Work Status foram conferidos no OpenChamber 2.11.1; versões anteriores não carregam a seção `source`.
- O badge do ícone na rail (`host.setBadge`) é um ponto visual + contagem no tooltip/aria-label; o OpenChamber 2.11.1 não suporta um contador numérico visível sobre o ícone.

## Licença

MIT.
