<p align="center">
  <img src="docs/images/panel-overview.png" width="360" alt="Painel GitLab MRs no OpenChamber mostrando merge requests abertos agrupados por projeto">
</p>

<h1 align="center">GitLab MRs para OpenChamber</h1>

<p align="center">
  <strong>Seus merge requests do GitLab na palma da mão, dentro do OpenChamber.</strong><br>
  Veja o que está aberto, abra a sessão certa e peça uma revisão ao agente — sem ficar pulando entre abas do navegador.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/OpenChamber-%3E%3D%202.11.1-2f81f7?style=flat-square" alt="Requer OpenChamber 2.11.1 ou superior">
  <img src="https://img.shields.io/badge/GitLab-API%20v4-fc6d26?style=flat-square" alt="Usa a API v4 do GitLab">
  <img src="https://img.shields.io/badge/token-read__api-1f883d?style=flat-square" alt="Token com permissão mínima read_api">
</p>

---

## O que é esta extensão?

A **GitLab MRs** é uma extensão do [OpenChamber](https://docs.openchamber.dev/sdk/) que mostra, em um painel lateral, todos os **merge requests abertos** dos projetos com que você está trabalhando — e ainda coloca um resumo deles na seção **Work Status** do próprio OpenChamber.

Ela foi pensada para o dia a dia de quem desenvolve:

- você abre o OpenChamber e já vê quais MRs estão esperando por você;
- cada MR aparece agrupado pelo projeto, com `!iid`, branch, tempo desde a última atualização e autor;
- com um clique você abre a **sessão do projeto**, o **MR no GitLab**, pede uma **revisão para o agente** ou **anexa o MR ao chat**;
- se aparecer um MR novo enquanto você trabalha, a extensão pode avisar por **notificação**.

Tudo é somente leitura no GitLab: a extensão consulta MRs abertos, mas **não faz merge, comentário, alteração de label nem push**.

---

## Para que serve na prática?

| Situação | O que a extensão faz por você |
| --- | --- |
| Você quer saber o que está aberto nos seus projetos | Lista os MRs abertos agrupados por projeto, com contagem e escopo configurável |
| Precisa revisar um MR sem perder o contexto da sessão | Botão **Ask agent** coloca um prompt de revisão completo no chat do OpenChamber |
| Quer ver o MR no GitLab rapidamente | Botão **Browse** abre o MR no navegador e mantém o painel da extensão ativo |
| O MR é de outro projeto que está com sessão em andamento | Botão **Session** troca para a sessão ativa/mais recente desse projeto |
| Quer usar o MR como contexto no chat | Botão **Attach** adiciona um chip do MR no composer da conversa |
| Acabou de abrir um MR e você quer ser avisado | Monitor em background envia notificação de novos MRs |

---

## Primeiro passo: crie um token do GitLab com permissão mínima

> **Importante:** a extensão só precisa **ler** merge requests. Crie um token novo, só para ela, com o menor acesso possível.

### Passo a passo no GitLab

1. Entre no seu GitLab (por exemplo, `https://gitlab.wefor.com.br`).
2. Clique na sua foto no canto superior direito → **Preferences** (ou **User settings**) → **Access Tokens**.
3. Clique em **Add new token** (ou **New token**).
4. Dê um nome fácil de reconhecer, por exemplo `openchamber-gitlab-mr`.
5. Escolha uma **validade curta** — recomendado **30 dias**.
6. Em **Scopes**, marque **somente `read_api`**:

   | Escopo | Marcar? | Por quê |
   | --- | --- | --- |
   | `read_api` | Sim, é o único necessário | Permite ler os merge requests dos projetos que seu usuário acessa |
   | `api` | Não | Daria permissão de escrita (comentários, merge, alterações) |
   | `read_repository` / `write_repository` | Não | A extensão não clona nem altera código |
   | `read_user` | Não | A extensão não precisa ler seu perfil |

7. Clique em **Generate token** e **copie o token na hora** — o GitLab mostra o valor uma única vez.
8. Abra o OpenChamber → painel **GitLab MRs** → engrenagem **Settings** → cole em **Access token (read_api)**. O campo tem formato de senha e é salvo automaticamente.
9. Preencha **GitLab host** com o endereço do seu GitLab, por exemplo `gitlab.wefor.com.br` (sem `https://` também funciona).

### “Preciso de um token por projeto?”

**Não.** Para ver MRs de **qualquer projeto** que seu usuário acessa, use um **personal access token (PAT)** com `read_api`, como acima. Ele funciona em todos os projetos do seu usuário, sem restringir a um projeto só.

- Se você quiser limitar de propósito a um único projeto ou a um grupo, existem **project access token** e **group access token** — mas eles só valem para aquele projeto/grupo.
- Se sua conta não for administradora e a tela do GitLab não permitir criar um PAT com `read_api`, crie pelo próprio GitLab em **Preferences → Access Tokens**; a extensão não precisa de administrador.
- Pode criar o token manualmente na interface do GitLab ou, se você usa o `glab`, por linha de comando:

  ```sh
  glab token create openchamber-gitlab-mr \
    --user root \
    --scope read_api \
    --duration 30d \
    --description "OpenChamber GitLab MRs (read_api)"
  ```

  > O comando imprime o token uma única vez no terminal. Não cole o valor em chats, logs ou arquivos compartilhados.

### Cuidados com o token

- Como o token tem validade curta, **renove de vez em quando**: crie outro com `read_api`, atualize em **Settings → Access token** e revogue o antigo em **GitLab → Preferences → Access Tokens**.
- **Nunca** use um token com `api`, `write_repository` ou permissões de administrador só para esta extensão.
- O OpenChamber (versão 2.11.1) guarda settings marcados como secretos no arquivo `guest-auth.json` do seu perfil **sem criptografia em repouso**. A extensão **não exibe o token** no painel, nos logs nem nas respostas da API, e só o envia ao seu GitLab configurado — mas quem tiver acesso ao seu usuário do sistema ou a um backup/sincronização dessa pasta pode ler o arquivo. Por isso: use escopo mínimo, validade curta, não sincronize/backupeie a pasta `.config/openchamber` e rotacione o token se houver dúvida.
- Para os detalhes técnicos da auditoria de segurança, veja [`docs/auditoria-seguranca.md`](docs/auditoria-seguranca.md).

---

## Instalação

**Requisitos**

- **OpenChamber 2.11.1 ou superior**
- Um GitLab acessível por **HTTPS** (cloud `gitlab.com` ou instância própria, ex.: `gitlab.wefor.com.br`)
- Acesso a um ou mais projetos Git cujo remote aponte para esse GitLab
- O Git instalado (para a extensão identificar o remote do projeto)

**Passos**

1. No OpenChamber, abra **Settings → Extensions**.
2. Em **Add extension (Folder, ZIP, or Git URL)**, adicione esta pasta do projeto **ou** a URL Git:

   ```text
   https://gitlab.com/otagamo/openchamber-gitlab-mr.git
   ```

3. Aprove as permissões pedidas no diálogo:
   - **Run a local service** — necessário para falar com o GitLab e salvar settings pelo painel;
   - **Send notifications** — para avisar de novos MRs;
   - **Session metadata** (`sessions`) — para os botões **Session** e **Browse** saberem qual sessão abrir;
   - **OpenCode read-only metadata** (`opencode`) — para descobrir projetos com sessões ativas/recentes. Só metadados (diretório e horário), nunca conversas.
4. Vá em **Settings → Extensions → GitLab MRs**:
   - **GitLab host**: ex. `gitlab.wefor.com.br`
   - **Access token (read_api)**: cole o token com permissão mínima que você criou
   - **Projects shown**: `Current project only`, `Projects with running sessions`, `Projects with recent sessions` (padrão) ou `All registered projects`
   - **Recent session window**: `Last hour`, `Last 24 hours` (padrão), `Last 3 days` ou `Last 7 days`
5. Para receber notificações, habilite a extensão também em **Settings → Notifications → GitLab MRs**.
6. Clique no ícone **GitLab MRs** na barra lateral direita do OpenChamber. Pronto!

> A interface da extensão (botões, painel, Work Status e settings) está em **inglês**, acompanhando o padrão do OpenChamber. Os rótulos aparecem como `Session`, `Browse`, `Ask agent`, `Attach`, `Copy link`, `Settings` e `Refresh`.

---

## Telas

<p align="center">
  <img src="docs/images/panel-overview.png" width="330" alt="Painel GitLab MRs com cards agrupados por projeto, botões Session, Browse, Ask agent, Attach e Copy link">
  <img src="docs/images/settings-overview.png" width="330" alt="Tela de Settings dentro do painel da extensão com campos GitLab host, Access token e escopos de exibição e notificação">
</p>

<p align="center">
  <em>Esquerda: painel GitLab MRs com MRs abertos agrupados por projeto. Direita: tela de Settings dentro do próprio painel.</em>
</p>

### O que aparece em cada parte

- **Cabeçalho:** ícone `!`, nome **GitLab MRs**, contagem total de MRs abertos em uma pill azul; botões de engrenagem (**Settings**) e **Refresh**.
- **Linha de escopo:** mostra quantos projetos foram verificados e qual filtro está ativo, por exemplo `6 projects · recent sessions`.
- **Grupo por projeto:** nome completo do projeto, contagem de MRs e cards individuais.
- **Card do MR:** `!iid`, branches `origem → destino`, tempo desde a atualização, título e autor.
- **Ações do card:**
  - **Session** — vai para a sessão ativa (ou mais recente) do projeto do MR;
  - **Browse** — abre o MR no GitLab e mantém o painel da extensão ativo;
  - **Ask agent** — envia para o chat um prompt de revisão com projeto, autor, URL, branches e instrução de análise;
  - **Attach** — anexa o MR como chip no composer do chat;
  - **Copy link** — copia a URL do MR para a área de transferência.
  - Clicar no **card** (fora dos botões) também equivale a **Ask agent**.

---

## Tudo que a extensão faz

- **Painel lateral próprio** — ícone na barra do OpenChamber, cards agrupados por projeto, atualização automática a cada 10 segundos e botão **Refresh** manual.
- **Work Status** — uma seção nativa do OpenChamber (até 15 linhas) com os MRs abertos no formato `!iid · projeto-curto`, resumo `N open · M projects` e link para abrir o MR.
- **Escopo de exibição configurável** — escolha ver só o projeto atual, projetos com sessões em execução, projetos com sessões recentes (padrão: últimas 24 h) ou todos os projetos registrados. Projetos de um mesmo MR são deduplicados por projeto GitLab.
- **Ações integradas ao OpenChamber** — **Session**, **Browse**, **Ask agent**, **Attach** e **Copy link** direto no card, sem precisar montar texto ou copiar branches na mão.
- **Notificações de novos MRs** — um monitor em background verifica periodicamente os projetos selecionados e avisa quando um MR novo aparece. Configure em **Projects to watch** (`All registered projects`, `Projects with running sessions` ou `Off`) e **Check interval** (1, 2, 5 ou 10 minutos; padrão 2 min).
  - A primeira leitura de cada projeto é silenciosa (serve de base): só MRs criados **depois** geram aviso.
  - Notificações exigem habilitar **GitLab MRs** em **Settings → Notifications** do OpenChamber.
- **Settings dentro do painel** — o botão de engrenagem abre um formulário no próprio painel (com botão **Back**), sem abrir outra janela nem navegador. As mudanças são salvas automaticamente.
- **Erros amigáveis** — mensagens curtas explicam o que fazer quando falta token, o host está inválido, o projeto não é Git, o token expirou ou o GitLab está fora do ar; banners de erro/configuração têm o botão **Copy Text** para copiar a mensagem.
- **Painel de Work Status em inglês** — os rótulos e mensagens seguem o idioma padrão do OpenChamber.

---

## Settings explicadas

| Campo | O que faz | Dica |
| --- | --- | --- |
| **GitLab host** | Endereço do seu GitLab (ex.: `gitlab.wefor.com.br`) | Precisa ser HTTPS; sem porta, caminho ou credenciais |
| **Access token (read_api)** | Token que a extensão usa para ler MRs | Sempre `read_api`; em branco mantém o token atual; após salvar aparece `Token saved` |
| **Projects shown** | Quais projetos entram no painel e no Work Status | `Projects with recent sessions` é o padrão equilibrado; `All registered projects` varre todos os projetos registrados |
| **Recent session window** | Janela de tempo para considerar uma sessão “recente” | Padrão `Last 24 hours`; útil para `Projects with recent sessions` |
| **Projects to watch** | Quais projetos o monitor de notificações acompanha | `Off` desliga os avisos; `All registered projects` acompanha todos |
| **Check interval** | Frequência da verificação em background | 2 minutos é o padrão; intervalos maiores gastam menos recursos |

---

## Segurança e privacidade (em linguagem simples)

- **Token com permissão mínima:** só `read_api`; nunca use `api` ou `write_repository` para esta extensão.
- **Somente leitura no GitLab:** a extensão só faz `GET` de merge requests abertos; não faz merge, comentário, label, push nem altera nada.
- **O token não aparece no painel:** ele é lido apenas pelo serviço local da extensão e enviado ao GitLab configurado no header `PRIVATE-TOKEN`; não vai para logs, respostas do painel, Work Status nem `watch-state.json`.
- **Comunicação local:** o serviço escuta apenas em `127.0.0.1` e exige o token de acesso emitido pelo OpenChamber; chamadas externas exigem HTTPS e não seguem redirecionamentos com credenciais.
- **Dados que a extensão lê do OpenCode:** apenas metadados de projetos/sessões (diretório e horário); nunca conteúdo de mensagens.
- **Atenção ao arquivo do host:** o OpenChamber 2.11.1 grava settings secretos em `guest-auth.json` em **plaintext**. A extensão não controla esse arquivo; proteja seu perfil do sistema, evite sincronizar/backupear `.config/openchamber` e use validade curta no token.
- **Relatório completo:** [`docs/auditoria-seguranca.md`](docs/auditoria-seguranca.md).

---

## Perguntas frequentes

**A extensão altera meus merge requests?**
Não. Ela só lê MRs abertos via `GET` na API v4 do GitLab. As ações são locais no OpenChamber: abrir link no navegador, trocar de sessão, montar prompt, anexar chip e copiar link.

**Vou gastar muito?**
Não há custo por requisição fora o próprio GitLab. O painel tem cache e faz polling a cada 10 s; o monitor de notificações consulta conforme o **Check interval**.

**Por que não aparecem MRs de outro GitLab?**
Hoje a extensão usa **um GitLab configurado por vez** (um `host` e um `token`). O remote Git do projeto precisa apontar para o mesmo host configurado; em escopos multi, projetos de outros hosts são ignorados. Se você trabalha com dois GitLabs, troque o host e o token em Settings conforme o caso.

**Quantos MRs aparecem?**
No painel são listados até 15 MRs abertos por projeto, agrupados; o Work Status mostra até 15 linhas (limite nativo de 16). Em escopos multi são consultados no máximo 50 projetos e as 500 sessões mais recentes.

**Uso `glab`? Preciso dele?**
Não. A extensão chama diretamente a API HTTPS do GitLab com o token que você configurou. O `glab` é só uma opção para criar o token por linha de comando.

**Meu token expirou ou apareceu erro de permissão. O que faço?**
Crie outro PAT com **somente `read_api`**, atualize em **Settings → Access token** e revogue o antigo no GitLab. Mensagens como `401`, `403` ou `Configuration needed` indicam token ausente/inválido, escopo insuficiente ou host divergente.

**A interface está em inglês. Por quê?**
A extensão acompanha o padrão do OpenChamber e usa rótulos em inglês (`Session`, `Browse`, `Ask agent`, `Attach`, `Copy link`, `Settings`, `Refresh`) para consistência com o restante do app.

**Onde ficam minhas configurações?**
Nas settings do OpenChamber em **Settings → Extensions → GitLab MRs**, persistidas pelo host do OpenChamber. O estado de notificações (`lastIid` por projeto) fica em `guest-data/gitlab-mr/watch-state.json`, sem tokens nem conteúdo de MRs.

**Por que o serviço consome memória mesmo com o painel fechado?**
Porque ele mantém o monitor de notificações ativo (`keepRunning`). Para economizar memória, desligue **Projects to watch** (`Off`) ou desabilite a extensão quando não estiver usando; veja [`docs/uso-de-memoria.md`](docs/uso-de-memoria.md).

---

## Limites atuais (com transparência)

- Um **host GitLab por vez** (sem seleção de token por host).
- Apenas **MRs abertos** (`state=opened`); MRs fechados/mergeados e filtros por branch não aparecem.
- A seção do Work Status usa o limite nativo de **16 linhas**; o painel lateral mostra todos os grupos, com até 15 MRs por projeto.
- Leitura multi projeto: limite de **50 projetos** por ciclo e as **500 sessões mais recentes**; falhas parciais aparecem como avisos e, sem OpenCode disponível, a extensão usa o projeto atual/diretórios já vistos.
- Um `token` cobre apenas um host; para trocar de GitLab, atualize **GitLab host** e **Access token** nas settings.
- O OpenChamber 2.11.1 grava o setting secreto em plaintext no `guest-auth.json`; a extensão não tem como criptografar o armazenamento do host (ver auditoria).

---

## Para desenvolvedores

Quer entender ou contribuir com o código? A documentação técnica está em [`docs/proposta-extensao.md`](docs/proposta-extensao.md).

**Estrutura**

```text
service/            serviço local (Node HTTP em 127.0.0.1)
  git-remote.ts     resolve o remote Git do diretório
  gitlab.ts         cliente da API v4 do GitLab (somente GET)
  opencode.ts       cliente read-only de metadados do OpenCode
  notifications.ts  estado e construção das notificações
  status-view.ts    linhas do Work Status
  app.ts            rotas /health, /status, /mrs, /settings, /check
  main.ts           entrada do serviço
  main.js           bundle gerado
panel/              painel da rail (iframe da extensão)
  main.ts           UI do painel e settings inline
  settings-schema.ts schema espelho das settings do manifest
  session-target.ts seleção da sessão do projeto do MR
  index.html        estilos com tokens --oc-*
  main.js           bundle gerado
docs/               proposta, auditoria de segurança, uso de memória e imagens
```

**Comandos**

```sh
npm install
npm run check     # typecheck + build + testes (56 testes)
npm run test      # testes unitários e HTTP com servidor real em loopback
npm run build     # gera service/main.js e panel/main.js
```

Após mudar `service/` ou `panel/`, rode `npm run build`. Mudanças no manifest (`package.json`) pedem desabilitar/habilitar a extensão em **Settings → Extensions** ou recarregar o painel para mudanças só de UI. O serviço é um processo de longa duração: após alterar `service/`, desabilite/habilite a extensão ou reinicie o OpenChamber.
