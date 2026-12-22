# Uso de memória das extensões do OpenChamber e possibilidades de redução

Medição feita em **2026-12-21** no OpenChamber **2.11.1 desktop** (Windows), com a extensão `gitlab-mr` instalada a partir de `C:\Projetos\Outros\openchamber-gitlab-mr` e o serviço `keepRunning` ativo.

## Resumo

O maior custo de RAM de uma extensão do OpenChamber **não é o bundle JS/CSS** (o serviço desta extensão tem ~26 KB), e sim o **processo do serviço local** (`contributes.service`). Cada serviço em execução aparece como um processo próprio `OpenChamber Extension.exe`; um serviço com `service.keepRunning: true` fica residente mesmo ocioso, e um serviço sem `keepRunning` é iniciado sob demanda e para após **10 minutos ociosos** (contrato do host).

## Medição real

| Processo / extensão | Working set | Memória privada | Observação |
| --- | ---: | ---: | --- |
| `gitlab-mr` (serviço `keepRunning: true`) | 138,6 MB | 66,1 MB | Residente 24/7; estado ocioso no momento da medição |
| `token-meter` (serviço `keepRunning: true`) | 86,8 MB | 78,2 MB | Residente por `keepRunning` |
| `resource-monitor` (serviço sem `keepRunning`) | 132,3 MB (pico observado) | — | Processo sumiu da lista depois de ficar sem chamadas; host para após 10 min ociosos e ele sobe de novo na próxima chamada |
| `OpenChamber Server.exe` | 142,7 MB | 428 MB | Referência do host (não é custo da extensão) |

Extensões instaladas em `~/.config/openchamber/extensions` no momento: `context`, `design-chamber` (`keepRunning: true`), `gitlab-pipelines`, `omo-preset`, `resource-monitor`, `token-meter` (`keepRunning: true`). A extensão `gitlab-mr` vem do caminho local do projeto, também com `keepRunning: true`.

Cuidados com os números:

- É um snapshot; varia com tempo de vida e uso da extensão.
- Working set inclui páginas compartilhadas e pode superestimar a pressão real; memória privada isola melhor.
- Painéis e seções do Work Status rodam no renderer do app; eles não apareceram como processos adicionais na listagem. A memória de iframes/painéis não foi medida isoladamente.
- Os valores são específicos do runtime Electron/Node do OpenChamber 2.11.1; o custo base do runtime domina, então micro-otimizações no bundle têm efeito pequeno no RAM.

### Como reproduzir a medição

```powershell
Get-Process | Where-Object { $_.ProcessName -like '*OpenChamber*' } |
  Sort-Object WorkingSet64 -Descending |
  Select-Object Id, ProcessName,
    @{n='WS_MB'; e={[math]::Round($_.WorkingSet64/1MB,1)}},
    @{n='Private_MB'; e={[math]::Round($_.PrivateMemorySize64/1MB,1)}} |
  Format-Table -AutoSize

# mapear PID do processo de extensão -> nome/título
Get-CimInstance Win32_Process -Filter "Name='OpenChamber Extension.exe'" |
  Select-Object ProcessId, CommandLine
```

## O que dá para reduzir

1. **Desabilitar ou remover extensões sem uso** em Settings → Extensions: derruba o processo do serviço (economiza dezenas a ~140 MB de WS por serviço). Reativar sobe sob demanda.
2. **Remover `service.keepRunning: true` de quem não precisa de trabalho em background**: o host inicia o serviço na primeira chamada (painel/Work Status) e o para após 10 min ociosos; a próxima chamada sobe de novo. Também evita o host relançar o serviço indefinidamente se ele morrer.
3. **Evitar serviços ociosos via UI aberta**: seções `statusSection.source` são consultadas no intervalo configurado (hoje 5 s no nosso manifest) enquanto visíveis, o que mantém o serviço acordado; painéis com polling (10 s no nosso) só mantêm o serviço vivo enquanto o painel está aberto. Fechar painéis ocultos/remover polling desnecessário reduz atividade e permite o host parar serviços sem `keepRunning`.
4. **Consolidar extensões/serviços** quando fizer sentido: cada serviço rodando custa o processo base (~85–140 MB WS nas medições). Menos serviços rodando = menos RAM total. Painéis/Work Status compartilham o renderer do app.
5. **No código do serviço**: bundle pequeno, cache com teto, estado pequeno, sem dependências pesadas, sem watchers/streams/timers acumulados. Nesta extensão o bundle do serviço é ~26 KB, o cache tem teto de 300 entradas e `watch-state.json` guarda só `lastIid` por projeto; o custo base do runtime domina.
6. **Escopo de exibição multi projeto**: `running`, `recent` e `all` leem metadados de projetos/sessões do OpenCode a cada consulta e, no pior caso (`all`), checam até 50 projetos GitLab em lotes de 4 com cache de 30 s por projeto. Isso aumenta CPU/rede e chamadas GitLab, mas não muda materialmente o working set; escopos `current`/`running`/`recent` limitam a quantidade típica de projetos. Recent ainda carrega até as 500 sessões mais novas (`/api/session?limit=500`).
7. **`service.schedule` em vez de `keepRunning` para trabalhos raros**: o host acorda o serviço no cron; com intervalo maior que 10 min ele pode parar entre execuções. Para notificações frequentes (1–10 min) o cron mantém o serviço sempre residente e não economiza RAM; com intervalo >10 min atrasa a notificação (ex.: checar a cada 30 min e dormir entre ciclos).

## Tradeoff específico da extensão `gitlab-mr`

A extensão usa `keepRunning: true` para monitorar novos MRs e notificar com o painel fechado. Opções:

| Modo | RAM ociosa | Notificações com painel fechado |
| --- | --- | --- |
| Atual: `keepRunning: true` + monitoramento | Processo residente (~139 MB WS / ~66 MB privado medidos) | Sim, a cada 1/2/5/10 min |
| Econômico: remover `keepRunning` | Serviço para ~10 min após a última UI/consulta (0 MB do processo após parar) | Não; painel/Work Status ainda funcionam sob demanda |
| Intermediário: `service.schedule` com intervalo >10 min | Dorme entre execuções; acorda para checar | Sim, com atraso (ex.: até 30 min) |

O host não tem API para alternar `keepRunning` dinamicamente por setting; é um campo estático do manifest. A escolha atual (notificações em background) assume o custo do serviço residente; para priorizar RAM, remover `keepRunning` e aceitar notificações só com UI aberta é a mudança de maior efeito.

## Limitações do que foi verificado

- Não foi medido o consumo de memória de iframes/painéis isoladamente nem picos ao abrir painéis.
- A medição foi pontual, com um projeto/sessão aberto e os serviços `gitlab-mr`/`token-meter` residentes.
- O tempo de parada de 10 min e o comportamento de `keepRunning` vêm do contrato do SDK 2.11.1 (`GUEST_SERVICES.md`) e da observação do `resource-monitor` saindo da lista; não foram medidos cronometrando-se os 10 min em laboratório.
