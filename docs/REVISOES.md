# Registro de revisão

## F0-01 · Revisão documental inicial · 11/12/2026

**Parecer — documentação preparada para validação de Cássio.** A arquitetura é tecnicamente viável para o escopo proposto, mediante os controles transacionais e de acesso descritos. A liberação de FND-01 depende do aceite do plano e das decisões de fundação.

| Escopo | Evidência |
|---|---|
| Requisitos | Leitura integral da versão 0.3.0 do documento mestre fornecido por Cássio |
| Destino | Conta `Cassio06` autenticada. Inventário dos repositórios acessíveis e consulta direta do nome provisório antes da criação |
| Viabilidade | Referências primárias de Supabase, PostgreSQL, Vite, Tailwind e requisitos de instalação PWA vinculadas à [arquitetura](ARQUITETURA.md) |
| Pontos de decisão | Competência, apropriação de despesas, trocas, recuperação em compras parceladas, devolução, comparabilidade e patrimônio registrados em [decisões](DECISOES.md) |
| Implementação | Fase documental. Os testes de aplicação e o aceite das planilhas reais pertencem às tarefas do backlog. |

O commit documental `273344c53398cf20b813fde04ddd7cb0dcf62fa1` foi confirmado em `refs/heads/main` no repositório privado. CA-47 foi verificado por metadados do GitHub, referência remota e comparação dos arquivos publicados com o commit local. A verificação pode ser repetida com `gh repo view Cassio06/hardware-manager --json url,visibility,defaultBranchRef`, `git ls-remote origin refs/heads/main` e `git status --short --branch`.

## FND-01 · Preparação da tarefa · 11/12/2026

Cássio autorizou o início da fundação e aceitou a direção visual. O Codex conferiu o repositório privado, definiu o escopo e encaminhou a tarefa ao Antigravity pelo terminal.

## FND-01 · Revisão técnica · 11/12/2026

**Parecer — aprovado com observação não bloqueante.** Revisão independente do Codex na branch `feat/fnd-01`. Base `462d0ff740320ab5202f69dfecc8470000451ae3`. Código revisado em `0e838481f3e3b2989263a621cb5ce4fba1f6f87b`, com autoria do Antigravity.

| Critério | Evidência |
|---|---|
| FND-01.1 · Ambiente reproduzível | Extração limpa do commit, `npm ci --no-fund` com sucesso e carregamento da aplicação pelo servidor local. |
| FND-01.2 · Validação automatizada | `npm run lint`, `npm run typecheck`, `npm test` e `npm run build` concluídos. Nove testes passaram em dois arquivos. |
| FND-01.3 · Interface responsiva | Conferência no navegador Orca em 320, 390 e 1280 px, com menus por largura, tema manual e persistência após recarregar. Foco visível verificado pelo teclado. O ajuste solicitado na revisão retirou identificadores internos, selos e o quadro de etapas futuras da tela inicial. |
| FND-01.4 · Integridade do Git | Diff comparado com a base, `git diff --check` aprovado, autoria preservada e varredura de padrões usuais de segredos sem ocorrências. |

**Observação P2.** Em `src/components/ThemeSelector.tsx:84`, o aviso de falha ao salvar diz que o tema voltará ao padrão do aparelho. Na reprodução com leitura disponível e `setItem` bloqueado, uma escolha anterior Escuro permaneceu salva. Após escolher Claro, a tela aplicou o novo tema durante a sessão e voltou para Escuro ao recarregar. Em uma futura revisão do componente, o Antigravity pode descrever a ocorrência como preferência atual temporária, sem afirmar qual tema será restaurado.

O Galaxy S25 Ultra e o notebook permanecem no aceite físico do MVP. A revisão aqui usou emulação de celular e navegador no PC. O resultado técnico é da branch de trabalho e aguarda autorização de integração.

## UX-01 · Revisão técnica inicial · 11/12/2026

**Parecer. Mudanças exigidas antes da validação com Cássio.** Base `eacb4996b96500148893f8c1b35931aad20be704`. Entrega do Antigravity em `a5e9fe4e846abac0df9530b51f3ee7a2c0bff78b`, conferida no remoto `origin/docs/ux-01`. O diff da entrega está restrito ao protótipo e ao guia.

1. **P1 · Importação sem origem selecionada.** Desmarcar todos os arquivos ainda expõe seis linhas, deixa uma selecionada e simula uma efetivação com o nome do arquivo de novembro. Restrinja prévia, conflitos, seleção, contagens e histórico às origens selecionadas. Bloqueie confirmação sem origem e demonstre reimportação idêntica sem duplicação. A correção de campos deve preservar a identidade da linha e a decisão explícita de conflito. CA-25/27/28. [Seleção e prévia](ux-01/app.js#L2943) · [Confirmação](ux-01/app.js#L4043)
2. **P1 · Volta pendente exibida como caixa realizado.** Marcar os R$ 550 como pendentes mostra R$ 0 na revisão e +R$ 550 com data de caixa na tela posterior. Preserve o estado e a data efetiva. Volta pendente fica a receber ou pagar. Volta paga e recebida têm sinais opostos quando liquidadas. Mantenha o rateio múltiplo como D-07 pendente. D-07/D-22. [Detalhe](ux-01/app.js#L2658) · [Confirmação](ux-01/app.js#L3960)
3. **P1 · Filtros do painel induzem leitura fora do recorte.** Trocar dezembro pelo trimestre mantém lucro de R$ 1.420, e faturamento e giro permanecem iguais inclusive em novembro e ao selecionar GPU. Use combinações sintéticas coerentes para os recortes demonstrados. Sinalize os recortes sem dados comparáveis. Preserve período, origem e categoria no detalhe, ou identifique explicitamente o escopo do exemplo. RF-11. [Filtros e KPIs](ux-01/app.js#L689)
4. **P1 · Primeiro clique perdido após edição.** Ao editar o nome da aquisição e clicar em Avançar para componentes, o primeiro clique mantém a etapa 1 em 320 e 1280 px. Corrija a atualização dos campos para preservar o botão e o foco na transição. Confira o caminho equivalente em aquisição, venda e troca com ponteiro e teclado, inclusive com aviso temporário visível. RNF-07/15. [Atualização dos campos](ux-01/app.js#L4151)
5. **P1 · Foco alcança o conteúdo por trás do modal.** Oito toques em Tab a partir da abertura de Nova operação levam foco para fora do painel e permitem percorrer a página atrás dele. Mantenha Tab e Shift+Tab no modal aberto, feche com Escape e restaure o foco ao acionador quando permanecer na tela. RNF-07/15. [Modal](ux-01/app.js#L267) · [Teclado](ux-01/app.js#L4336)

**Verificações independentes.** Chromium headless abriu o protótipo diretamente como arquivo local. Nove rotas principais verificadas a 320 px, sem estouro horizontal, exceções JavaScript ou requisições externas no teste. Foram reproduzidos os cinco achados acima. O aceite físico no Galaxy S25 Ultra e no notebook segue pendente. `git diff --check` passou na entrega.

**Retorno.** Corrigir os cinco achados em um incremento coeso na mesma branch, apenas no protótipo e no respectivo guia. Publicar o novo SHA com testes dos casos reproduzidos e critérios de aceite UX-01 pertinentes. A validação de Cássio e a definição D-04 antecedem EST-01.

### Reavaliação da UX-01 após correções

**Parecer. Mudanças exigidas nos casos abaixo.** Revisão do SHA `2690f2729f4f2a04abda37ec9079f3a39e2fb386`, publicado em `origin/docs/ux-01`, sobre a base `00d370477cd2d0b14df3410e23d71f83a949c070`.

- **P1 · Classificação e elegibilidade de linhas históricas.** Com apenas dezembro selecionado, marque `IMP-03`, o PC 2080 SUPER em andamento com quantidade e custo ausentes. O resultado conta dois registros efetivados, incluindo o PC sem correção ou vínculo. Preserve esse caso em revisão ou ofereça vínculo explícito à aquisição aberta. Exija resolução explícita de valor ausente e divergência para venda histórica conforme RF-10.4 e CA-26. Preserve o caso distinto de estoque inicial com custo desconhecido (CA-31). [Validação da seleção](ux-01/app.js#L1047)
- **P1 · Contagem do vínculo a existente.** Selecione só novembro, desmarque `IMP-01` e vincule o conflito `IMP-06` ao existente. O resultado mostra um registro efetivado na mesma contagem das novas entradas, sem informar o vínculo separado ou o registro de destino. Na confirmação e no resultado, identifique o alvo de exemplo e conte vínculos separadamente de novas vendas. Preserve essa distinção também na retentativa e na reversão simuladas. CA-27/28. [Resolução e confirmação](ux-01/app.js#L4653)
- **P1 · Volta liquidada com data vazia.** Apague a data efetiva da volta de R$ 550, revise e confirme. O detalhe informa entrada efetiva de R$ 550 com data “Não informada”. Exija data efetiva ao confirmar uma volta liquidada ou preserve o valor como pendente, sem registro efetivo no caixa. D-22. [Revisão e confirmação](ux-01/app.js#L3328) · [Descrição do caixa](ux-01/app.js#L1000)

**Verificações independentes.** Chromium local via arquivo. Passaram bloqueio sem origem, prévia restrita à origem e reimportação idêntica, volta a receber pendente e liquidação de volta paga e recebida com data informada, mudança de recorte e passagem dos filtros ao detalhe, primeiro clique após edição de aquisição em 320 e 1280 px e ciclo Tab/Shift+Tab/Escape com retorno de foco. Nove rotas a 320 px sem estouro horizontal, exceções JavaScript ou requisições externas na execução. `node --check` e `git diff --check` passaram. Os três cenários acima foram reproduzidos.

**Retorno.** Corrigir somente os cenários apontados no protótipo e no guia, usando as regras aprovadas. Verificar os três casos e os caminhos válidos equivalentes, preservar os cinco avanços da rodada e publicar o novo SHA na mesma branch.

### Aceite técnico da UX-01

**Parecer. Aprovada tecnicamente para validação de Cássio.** SHA `79e8ed55d6256ff75cf3fbfbd4ccfae08b09e086`, entregue pelo Antigravity e confirmado em `origin/docs/ux-01`. O diff corretivo, sobre a base `6e9dd10b55df467bc708cd7c409748768d946f82`, está restrito ao protótipo e ao guia.

- **Importação.** A linha histórica do PC com campos ausentes ficou fora das entradas novas. O vínculo explícito à aquisição aberta `AQ-2026-04` foi aceito e contado em separado. O vínculo de conflito à venda `VN-2026-10` permaneceu separado na confirmação, na falha parcial, na retentativa e na reversão. A venda histórica válida e a unidade de estoque inicial com custo ausente continuaram elegíveis. A prévia ficou restrita à origem escolhida, o avanço sem origem ficou bloqueado e o reenvio idêntico na sessão não duplicou linhas.
- **Trocas e caixa.** A confirmação da volta liquidada sem data ficou bloqueada. Como pendente, a volta não gerou movimento de caixa. Com data efetiva, os testes verificaram sinais opostos para pagamento e recebimento. O rateio múltiplo continuou marcado como D-07 pendente.
- **Navegação e evidências.** Passaram 14 cenários independentes no Chromium via arquivo local e novamente na cópia HTML portátil. Foram verificados nove destinos principais a 320 px, mudança do recorte e chegada ao detalhe com filtros, primeiro clique e foco após edição em 320 e 1280 px, e Tab, Shift+Tab e Escape no modal. A execução não detectou estouro horizontal, exceções JavaScript ou requisições externas. `node --check`, `git diff --check` e o [CI do SHA revisado](https://github.com/Cassio06/hardware-manager/actions/runs/48733038627) passaram.

A validação por Cássio no Galaxy S25 Ultra e no notebook ainda está pendente. O aceite das jornadas e a definição de D-04 antecedem EST-01.

## EST-01 · Revisão técnica inicial · 11/12/2026

**Parecer. Mudanças exigidas.** Base `edc7de41a2b207e9384524dc0288c8ac6e84bec4`. Entrega do Antigravity em `b0d62b37eafb40777868e7ded547faad2b16ea5c`, conferida em `origin/feat/est-01`. [CI da entrega](https://github.com/Cassio06/hardware-manager/actions/runs/48739500877)

1. **P1 · Uma compra pode ser gravada duas vezes após perda da resposta.** No Chromium com Supabase efêmero, confirmei uma compra e interrompi a entrega da resposta após o sucesso da RPC. O banco tinha uma compra. A tela permitiu editar o nome de uma unidade e confirmar novamente. A edição gerou outra chave e o banco ficou com duas compras. Preserve a confirmação original enquanto o resultado estiver incerto. Permita recuperar o resultado ou reenviar o mesmo conteúdo com a mesma chave antes de tratar uma edição como nova compra. Cubra edição, saída e recarga do formulário dentro do fluxo suportado e mantenha a edição disponível quando o servidor confirmar que rejeitou a operação. [Chave e envio do formulário](../src/components/acquisitions/AcquisitionCreateWizard.tsx#L105)
2. **P1 · Consultas podem exibir totais incompletos como completos.** O PostgREST local limita cada resposta a 1.000 linhas. As consultas de aquisições e unidades na lista não tratam esse limite. Na fixture legada com 1.001 unidades de 1 centavo, lista e detalhe mostraram 1.000 unidades e 1.000 centavos. Na lista, o mesmo limite se aplica às unidades de vários lotes e às próprias aquisições. Use leituras paginadas ou agregação autorizada com dados completos. Confira mais de 1.000 unidades distribuídas em lotes válidos, mais de 1.000 aquisições e o detalhe de registros legados dentro do escopo suportado. Preserve o isolamento e evite depender de uma URL com todos os IDs. [Consulta da lista](../src/acquisitions/supabaseAcquisitionsService.ts#L203) · [Limite API](../supabase/config.jsonc#L20)
3. **P1 · Geração de SKU perde dígitos após 9.999.** No PostgreSQL efêmero, com o contador em 9.999, o próximo número gerou `GPU-1000` porque `lpad` limita o resultado a quatro caracteres. Quando os prefixos resultantes já existem, a geração pode ficar tentando colisões e impedir novas entradas. Preserve todo o número da sequência com no mínimo quatro dígitos e mantenha os SKUs existentes. Verifique a transição e o comportamento com SKU pré-existente e concorrência. [Gerador de SKU](../supabase/migrations/20261211000400_est01_acquisitions_and_cost_allocation.sql#L122)
4. **P2 · A formatação pode mostrar centavos incorretos na faixa aceita.** A formatação exibiu `R$ 90.071.992.547.409,90` tanto para `9007199254740990` quanto para `9007199254740991` centavos. Formate os componentes inteiros ou alinhe a faixa de valores aceita ponta a ponta. Confira valores adjacentes e os totais do resumo. [Formatação BRL](../src/domain/acquisitions.ts#L130)

**Verificações independentes.** `npm test` passou com 43/43. Após alinhar as variáveis de banco e Mailpit às portas isoladas, `npm run test:integration` passou com 16/16 no Supabase efêmero local. No mesmo ambiente, foram reproduzidos os pontos de duplicação, truncamento de consulta e SKU. A formatação foi conferida em Node.js. `git diff --check` passou. O banco de revisão foi encerrado. A validação física no Galaxy S25 Ultra e notebook segue pendente.

**Retorno.** Corrigir os quatro pontos em uma rodada na mesma branch, com evidência específica dos cenários reproduzidos. EST-02 aguarda a revisão da EST-01.

### Reavaliação da EST-01 após correções

**Parecer. Mudanças exigidas na reconciliação de confirmações.** Base `82341cc796c2dffbd0f73d354541b9b1d42fe0b2`. SHA revisado `bd763909b5f0048692a59be49553e8d968538652`, publicado em `origin/feat/est-01`.

1. **P1 · A ausência momentânea de um resultado libera a edição antes de a transação terminar.** No Chromium e Supabase efêmero, a confirmação original chegou ao banco e ficou aguardando a liberação do contador da empresa. Simulei perda de resposta no navegador. Ao clicar em **Verificar se já foi gravada**, a tela declarou que a operação não foi gravada, liberou a edição e apagou o marcador. A transação original concluiu em seguida e a confirmação depois da edição criou uma segunda compra. Uma consulta sem recibo indica resultado ainda incerto enquanto houver possibilidade de a tentativa original chegar ou concluir. Preserve a trava após recarga, saída da tela e consulta manual. Permita recuperar o recibo, repetir exatamente a mesma confirmação ou liberar o formulário após uma rejeição terminal ou encerramento da tentativa anterior garantido pelo servidor. Cubra a consulta durante a execução e antes de uma entrega atrasada. Aplique o mesmo contrato à conclusão de alocação. [Consulta do recibo](../supabase/migrations/20261211000500_est01_review_hardening.sql#L124) · [Liberação no formulário](../src/components/acquisitions/AcquisitionCreateWizard.tsx#L536)
2. **P1 · A recuperação automática repete consultas em sequência quando a rede falha.** Ao recarregar com uma compra pendente, abortei cinco consultas consecutivas de reconciliação no Chromium. A aplicação enviou seis consultas sem interação e só parou na resposta bem-sucedida. O efeito depende do objeto `auth` recriado a cada renderização e o erro altera a chave da tela. Estabilize as dependências e mantenha o aviso de tentativa pendente. Controle retentativas automáticas ou ofereça uma ação manual com a consulta em andamento sinalizada. [Recuperação após recarga](../src/App.tsx#L114)

**Verificações independentes.** Passaram 45/45 testes locais e 18/18 integrações em Supabase efêmero. No Chromium e no banco de revisão, confirmei a recuperação de uma compra já gravada após recarga sem duplicação, a lista e o detalhe com 1.001 unidades e totais completos, o SKU `GPU-10000` após 9.999, e os dois achados acima. O teste local cobriu valores adjacentes na faixa monetária aceita. `git diff --check` passou e a instância efêmera foi encerrada. O [CI desse SHA](https://github.com/Cassio06/hardware-manager/actions/runs/48742368374) passou na segunda tentativa. A primeira falhou por uma rejeição assíncrona no teste FND-03.4, fora do diff da rodada, conforme o log.

**Retorno.** Corrigir o contrato de reconciliação e a repetição automática na mesma branch, preservando as outras correções e o tratamento de rejeição definitiva. EST-02 e o aceite físico continuam pendentes.

### Aceite técnico da EST-01

**Parecer. Aprovada tecnicamente na branch de trabalho.** SHA `263371eb6cd7e9dd1e01bcdbf27bc1e1fef2553a`, publicado pelo Antigravity em `origin/feat/est-01`, sobre a base `3fe2ab2072247152253fd277724afe9fedbe9d99`. A cota do Antigravity foi atingida após a publicação. O Codex conferiu o checkpoint e reexecutou a validação sem depender do relatório de encerramento.

- No Chromium com Supabase efêmero, a perda de resposta durante a transação manteve a edição bloqueada. Após o commit, a verificação recuperou a única compra gravada. Com conexão interrompida na recarga, observamos uma consulta automática. A verificação manual recuperou o resultado após o retorno da conexão.
- Os testes de integração cobriram a consulta durante a transação, a recuperação de recibo quando o cancelamento aguarda um commit e o bloqueio de chegada atrasada de uma chave cancelada, tanto na aquisição quanto na primeira alocação. O registro de encerramento e as operações de escrita compartilham a coordenação transacional pela chave. A consulta exige empresa autorizada e a identidade do autor.
- `npm test` passou com 46 testes, `npm run typecheck` passou e a integração local em Supabase efêmero passou com 19 testes. O Chromium também verificou 1.001 unidades na lista e no detalhe e o SKU `GPU-10000` após 9.999. `git diff --check` passou e a instância de revisão foi encerrada.
- O [CI do SHA](https://github.com/Cassio06/hardware-manager/actions/runs/48744980462) passou na segunda tentativa. A primeira apresentou a rejeição assíncrona intermitente de `P0409` no teste FND-03.4. O código do teste aguarda o commit antes de anexar a verificação da rejeição esperada. Registra-se a observação sobre o teste para estabilização em uma revisão futura.

A recuperação na interface foi verificada após recarga na sessão da mesma aba. A validação em aparelhos físicos e a autorização de integração ainda estão pendentes.

## EST-02 · Revisão técnica inicial · 11/12/2026

**Parecer. Mudanças exigidas.** Base `f479e905c0c35a5cd95a8db68c1e94436ff5b5e2`. SHA revisado `1c8ce163c26a29a2d642c48d314745edd3f08260`, confirmado em `origin/feat/est-02`. [CI da entrega](https://github.com/Cassio06/hardware-manager/actions/runs/48757293601)

1. **P1 · A revisão de preço perde a versão que o usuário conferiu.** Em Chromium e Supabase real, revisei a alteração de R$ 100 para R$ 150. Outra sessão gravou R$ 130. Cliquei em **Recarregar** no detalhe. A revisão continuou mostrando R$ 100 como preço anterior, mas a confirmação usou a versão recém-carregada e gravou R$ 150 sobre R$ 130. Vincule versão, preço anterior e valor proposto ao mesmo snapshot da revisão. Se a versão mudar, exija nova revisão explícita antes de gravar. Preserve o reenvio da confirmação original com o mesmo payload e a mesma chave quando a resposta for incerta. [Revisão e envio](../src/components/inventory/InventoryItemDetailView.tsx#L185) · [Recarga do detalhe](../src/components/inventory/InventoryItemDetailView.tsx#L410)
2. **P1 · Limpar filtros na consulta padrão deixa o estoque em carregamento.** Abri Estoque sem filtros e cliquei em **Limpar filtros**. Duas tentativas deixaram a tela em “Carregando estoque...” sem disparar nova requisição. O estado de carregamento muda, mas o objeto de consulta permanece o mesmo. Limpar deve manter o resultado padrão visível ou iniciar uma consulta que termine. Cubra a primeira abertura, limpeza repetida, limpeza após filtro aplicado e recuperação a partir de erro. [Ação de limpeza](../src/components/inventory/InventorySection.tsx#L367)
3. **P1 · Data de saída futura produz idade disponível.** Em uma fixture legada sintética, unidade vendida com entrada cinco dias atrás e evento de saída previsto 30 dias à frente retornou `age_state = known` e 35 dias. Exiba idade indisponível quando a saída usada para o cálculo superar a data de negócio, inclusive em filtros e totais. Preserve o cálculo válido de saída efetiva passada. CA-14. [Cálculo da idade](../supabase/migrations/20261211000700_est02_inventory_query_and_price_change.sql#L279)

**Verificações independentes.** Passaram 61/61 testes locais, `npm run typecheck`, 24/24 integrações em Supabase efêmero e `git diff --check`. A conferência em Chromium a 320 px reproduziu limpeza de filtros e concorrência com revisão aberta. No mesmo ambiente, a consulta retornou corretamente duas unidades físicas e uma disponível. A instância de revisão foi encerrada. Notebook e Galaxy S25 Ultra físicos seguem pendentes.

**Retorno.** Corrigir os três achados em um incremento da mesma branch. Inclua regressões dos cenários reproduzidos e mantenha evidências de isolamento, paginação e preservação de preço, custo e histórico. EST-03 aguarda o aceite técnico da EST-02 e a decisão D-05 pertinente.

### Aceite técnico da EST-02

**Parecer. Aprovada tecnicamente na branch de trabalho.** Base `3472d8f164a30fb04f6534a9074a9595ab5c00af`. SHA revisado `7df583b22bf1257df07560e7cf419e3912715228`, confirmado em `origin/feat/est-02`.

- Em Chromium a 320 px, duas limpezas consecutivas na consulta padrão mantiveram a lista visível, sem carregar desnecessariamente. A regressão de componentes cobriu limpeza após consulta filtrada e recuperação de erro.
- Outra sessão alterou o preço de R$ 100 para R$ 130 enquanto a revisão de R$ 150 estava aberta. Recarregar manteve a confirmação bloqueada. Uma nova revisão mostrou R$ 130 como valor anterior. Após perda simulada da resposta confirmada, recarregar e reenviar preservou payload e chave e deixou um único evento para essa mudança.
- No Supabase real, uma saída futura permaneceu com idade nula e apareceu no filtro de idade indisponível. A consulta de controle retornou dois itens físicos e um disponível. A migration aditiva preservou o contrato da consulta e as regras anteriores.
- `npm test` passou com 64 testes, `npm run typecheck` passou e a integração local passou com 25 testes em Supabase efêmero. O [CI desse SHA](https://github.com/Cassio06/hardware-manager/actions/runs/48759170024) passou na primeira tentativa. `git diff --check` passou e a instância de revisão foi encerrada.

A validação física no notebook e no Galaxy S25 Ultra e a integração à `main` seguem pendentes. EST-03 depende da definição dos custos diretos de inspeção e manutenção em D-05.

## EST-03 · Revisão técnica inicial · 11/12/2026

**Parecer. Mudanças exigidas.** Base `219d4b59e4f2a6dfcb070629479a16a96fb4a15a`. SHA revisado `6aece74a337aab5eaae7d57763ce840992fc212c`, confirmado em `origin/feat/est-03`. [CI da entrega](https://github.com/Cassio06/hardware-manager/actions/runs/48762844314)

1. **P1 · Avaria incompleta é confirmada e desaparece do acompanhamento.** Com uma conta proprietária sintética, enviei a RPC com descrição válida e sem categoria e gravidade. O banco registrou um evento de avaria, mas o agrupamento da aplicação retornou zero avarias acompanháveis. Os testes `NOT IN` passam por campos nulos nas validações de categoria, gravidade e ação de atualização. Rejeite valores obrigatórios ausentes ou inválidos tanto no registro quanto na reclassificação/resolução, antes de alterar evento ou versão. Cubra campos omitidos, nulos e atualização válida com vínculo à avaria original. [Validação SQL](../supabase/migrations/20261211000900_est03_inspection_maintenance_and_direct_costs.sql#L788) · [Agrupamento](../src/domain/technicalEvents.ts#L322)
2. **P1 · Concluir alocação pendente pode deixar estoque e detalhe ilegíveis.** Em Supabase efêmero, cadastrei uma peça com valor contratado no limite aceito de `9007199254740991` centavos e alocação pendente. Registrei 1 centavo de teste e concluí a alocação com o valor contratado. Ambas as operações foram aceitas. O total persistido ficou em `9007199254740992` centavos e o serviço deixou de carregar a lista e o detalhe. Valide a soma de custo atribuído e custos diretos dentro das transações que podem alterar qualquer parcela. Cubra a ordem inversa, concorrência, valor exatamente no limite e rejeição sem efeitos parciais. Preserve a leitura autorizada e exata dos registros já válidos. [Validação de custo direto](../supabase/migrations/20261211000900_est03_inspection_maintenance_and_direct_costs.sql#L949) · [Conclusão de alocação](../supabase/migrations/20261211000400_est01_acquisitions_and_cost_allocation.sql#L1062)

**Verificações independentes.** `npm test` passou com 71 testes e `npm run typecheck` passou. As 29 integrações passaram em Supabase efêmero local. Teste adicional confirmou R$ 650 para R$ 600 de aquisição e R$ 50 de custo direto. Dois cenários adicionais reproduziram os achados acima. `git diff --check` passou. A instância de revisão foi encerrada. A validação física segue pendente.

**Retorno.** Corrigir os dois achados na mesma branch e incluir regressões com Supabase real. A próxima etapa aguarda o aceite técnico.

### Reavaliação da EST-03 após correções

**Parecer. Correções funcionais verificadas. Aceite técnico aguarda estabilização do teste de integração.** Base `41158ae3293c595baa34015ac5ecc55e294059ec`. SHA revisado `803095cd7ec17de568ec9fe984984f8d23ecbd00`, confirmado em `origin/feat/est-03`.

- No Supabase efêmero local, a avaria incompleta retornou `22023` e deixou zero eventos de avaria. A conclusão de alocação que excederia o teto também retornou `22023`. A alocação permaneceu pendente, e a lista e o detalhe continuaram legíveis. O caso de custo regular retornou R$ 650. Passaram `npm test` com 71 testes, `npm run typecheck` e `git diff --check`.
- **P1 · A suíte depende de uma corrida com vencedor específico.** O teste de concorrência envia simultaneamente dois registros de inspeção com custos de R$ 10 e R$ 20 para a mesma peça que já tinha R$ 50 de custo direto. O contrato permite que qualquer um confirme, com o outro recebendo `P0411`. O teste posterior exige R$ 70 de custo direto e R$ 670 de custo total. Na execução local, venceu a inspeção de R$ 10. O estoque retornou corretamente R$ 60 de custo direto e a suíte ficou em 30/31. Use uma fixture independente para a verificação final ou derive os totais do vencedor observado, mantendo a prova de uma única gravação e do conflito da tentativa perdedora. [Corrida](../tests/integration/supabase-est03-technical.test.ts#L600) · [Expectativa](../tests/integration/supabase-est03-technical.test.ts#L1428)

O [CI original desse SHA](https://github.com/Cassio06/hardware-manager/actions/runs/48765433891) passou. A instância de revisão local foi encerrada. Publique a correção da suíte na mesma branch com evidência de execuções repetidas e CI do novo SHA.

### Aceite técnico da EST-03

**Parecer. Aprovada tecnicamente na branch de trabalho.** SHA `0fe667564fd27706453fbfbdeff7f9861d84862a`, confirmado em `origin/feat/est-03`. O diff após o parecer anterior altera apenas a suíte de integração.

- A prova de concorrência exige um único evento e lançamento de custo, conflito de versão na tentativa perdedora e soma exata com o valor da tentativa confirmada. A expectativa usa o resultado da corrida.
- No Supabase efêmero de revisão, passaram 5/5 testes da suíte técnica e 31/31 na integração completa. O [CI do SHA revisado](https://github.com/Cassio06/hardware-manager/actions/runs/48766555208) passou na primeira tentativa, incluindo 71 testes unitários e de componentes. `git diff --check` passou e o ambiente efêmero foi encerrado.

Validação física no notebook e no Galaxy S25 Ultra e integração à `main` permanecem pendentes. FIN-01 depende dos complementos de D-05 aplicáveis à compra e às despesas.

## FIN-01 · Revisão técnica inicial · 11/12/2026

**Parecer. Correções exigidas.** SHA integrado `d23498c542c837dbbafcea3688f74fdd87722c33`, verificado em `origin/feat/fin-01`. Frontend de `935ce8d` integrado com autoria preservada.

1. **P1 · Compra com pagamento inicial pode enviar sem recuperação após recarga.** O assistente chama `savePendingCommandMarker` antes de enviar a aquisição, mas o armazenamento anterior retorna sem confirmar gravação e suprime falhas de sessão. FIN-01 inclui a criação de uma obrigação e a saída de caixa no mesmo comando. Se a sessão do navegador não guardar o marcador e a resposta se perder, recarregar libera uma nova chave. A compra e o pagamento já realizados podem então ser duplicados. Exija confirmação do marcador opaco antes de enviar uma compra com liquidação inicial, alinhada ao comportamento de Financeiro. Cubra storage inacessível, ausência de chamada ao RPC e retomada com chave estável ao restabelecer o storage. [Envio da compra](https://github.com/Cassio06/hardware-manager/blob/d23498c542c837dbbafcea3688f74fdd87722c33/src/components/acquisitions/AcquisitionCreateWizard.tsx#L598) · [Armazenamento](https://github.com/Cassio06/hardware-manager/blob/d23498c542c837dbbafcea3688f74fdd87722c33/src/acquisitions/pendingCommandStorage.ts#L34)
2. **P1 · A tela omite custos diretos antigos que ainda precisam ser pagos.** A consulta devolve apenas os 100 mais recentes sem total ou cursor. As ações de vínculo são construídas somente com esses itens na tela Financeiro. Com 101 custos elegíveis, faltam uma indicação de truncamento e um caminho para selecionar o custo mais antigo sem tratar os posteriores primeiro. Entregue acesso paginado ou busca com contagem ou continuação explícita. Exercite o 101º custo, confirmação e retorno coerente da lista após efetivar, preservando RLS e unicidade da origem. [Limite no banco](https://github.com/Cassio06/hardware-manager/blob/d23498c542c837dbbafcea3688f74fdd87722c33/supabase/migrations/20261211001100_fin01_payables_expenses_and_cash.sql#L2898) · [Ações disponíveis](https://github.com/Cassio06/hardware-manager/blob/d23498c542c837dbbafcea3688f74fdd87722c33/src/components/finance/FinanceOverviewView.tsx#L1008)

**Evidências.** CI `48817531868` verde no SHA revisado. Reexecução independente de 49 testes em seis arquivos de domínio, serviço e UI e de sete testes de integração e upgrade da FIN-01 no Supabase isolado. Ambos passaram. O ambiente isolado foi encerrado, e `git diff --check` passou. O Chromium reportado pelo Antigravity usou serviços sintéticos no App. A reavaliação deve testar a jornada afetada com App e Supabase juntos. Validação física segue pendente.

### Aceite técnico da FIN-01

**Aprovada tecnicamente na branch de trabalho.** SHA `5bb28f5356c89a5dfc3f0787b2a734283bdb8ddf`, confirmado em `origin/feat/fin-01`. CI `48823240266` verde no SHA com build, verificações de permissões, integrações e E2E com Supabase.

- A confirmação financeira no assistente de compra exige gravação e verificação do marcador opaco. No Chromium com App e Supabase efêmero local, impedir a gravação do marcador resultou em zero compras, obrigações e movimentos. Ao restabelecer o armazenamento, a mesma chave produziu uma compra e uma saída de R$ 1.050.
- A migration aditiva torna os custos diretos acessíveis com busca e paginação no servidor, preservando RLS e vínculo único. No mesmo teste local, localizei e liquidei o 101º custo, o mais antigo. A lista voltou para a última página válida e a obrigação apareceu no Financeiro.
- Reexecutei 31 testes de componentes/serviço em três arquivos, oito integrações reais e o E2E em Chromium a 320 e 1280 px, sem estouro horizontal. Mobile mostrou cinco destinos numa linha, com alvos de pelo menos 61 × 48 px. Os dois ambientes efêmeros de revisão foram encerrados.

Validação de Cássio no Galaxy S25 Ultra, PC e notebook e integração à `main` seguem pendentes. A próxima entrega dependente no backlog é NEG-01 e precisa especificar o tratamento de sinal em expiração.

## Aceite técnico da NEG-01 · 11/12/2026

**Aprovada tecnicamente na branch de trabalho** em `31a8b3df2cc448da567c342dbe747aa1ce9249b5`, com CI `48837978475` verde. A integração preserva os commits dos dois leads. O Codex retomou os testes em contingência sobre o checkpoint `e60ee17`; Claude Sonnet 5.5 High revisou esse diff sem bloqueios.

Lint, tipos, build, 152 testes locais, sete testes de integração da NEG-01 e os fluxos de Reservas e Financeiro no App com Supabase e Chromium isolados passaram. A validação cobriu sinal, previsões, devolução, vencimento, retenção, seleção direto do estoque e recuperação após recarga. As integrações verificam os totais de estoque e o efeito líquido das devoluções.

Observações de baixo impacto no script de navegador: os textos 27 e 28 podem corresponder a valores fora dos contadores, e a lista de movimentos após devolução verifica a quantidade sem comparar cada valor e direção. Reforçar essas asserções ao ampliar a suíte com NEG-02. Aceite físico e integração estável continuam pendentes.

## Primeira revisão integrada da NEG-02 · 11/12/2026

**Mudanças exigidas** em `origin/feat/neg-02` no SHA `9586ebd505c1ab8f7afae27413f4352f4441aa59`, sobre a NEG-01 aprovada. O commit `c588c11` do Claude foi publicado e integrado com autoria preservada. Antigravity está corrigindo os achados na branch de trabalho.

1. **P1 · Fatos efetivos com data futura e saída anterior à entrada conhecida.** `supabase/migrations/20261211001400_neg02_sales_conversions_and_receivables.sql:1392` e as validações das datas iniciais e posteriores nas linhas 1776, 1889, 3039 e 3465 aceitam datas futuras. O teste CA-08 chega a liquidar encargo com data de amanhã. A confirmação também aceita saída anterior à entrada conhecida da unidade. Validar as datas efetivas no servidor, pelo fuso da empresa, preservar vencimentos futuros e unidades com data de entrada desconhecida. Exercitar rejeição atômica, datas válidas e períodos independentes.
2. **P1 · Previsões em aberto acima do saldo e falso vencimento.** A validação em `supabase/migrations/20261211001400_neg02_sales_conversions_and_receivables.sql:2070` e a atualização em 3194 permitem reduzir o saldo da venda sem tratar as previsões sem vínculo. Lista, totais, filtro de vencidas e detalhe podem indicar pendência inclusive após a quitação integral. Tratar recebimentos com e sem vínculo sem perder histórico e alinhar os indicadores ao saldo exigível.

O Codex verificou os SHAs remotos, rodou `git diff --check` e reexecutou 72 testes focados de App, domínio, serviço e componentes. Antigravity reportou 52 testes de integração e E2E real em Chromium. O CI remoto [48847800243](https://github.com/Cassio06/hardware-manager/actions/runs/48847800243) ainda executava a etapa Supabase na última checagem da revisão. Reavaliar o novo SHA com regressões reais, E2E e foco/teclado. O aceite físico por Cássio continua pendente.


## Reavaliação da NEG-02 · 11/12/2026

**Aprovada tecnicamente com observação** em `origin/feat/neg-02`, SHA `bd436606b648acb2ba25c33dc79ab6526779834e`. O Codex reexecutou 74 testes focados, verificou o diff e o [CI 48851340301](https://github.com/Cassio06/hardware-manager/actions/runs/48851340301) no SHA publicado. O CI passou em lint, tipos, 213 testes locais, build, RLS/grants, 54 integrações em Supabase real e E2E FIN-01, NEG-01 e NEG-02 no Chromium.

A migration 001500 bloqueia datas futuras no fuso da empresa e saída anterior à entrada conhecida, mantém os vencimentos como previsões e limita o saldo das parcelas ao recebível da venda. O upgrade preserva os recibos sem vínculo. O cenário pós-F5 confirmou no PostgreSQL uma venda, uma linha, uma saída e uma entrada de caixa.

**P2 · Validação do limite monetário no formulário.** Em `src/components/sales/saleDraft.ts:331`, a soma de previsões usa `number`. Se valores individuais válidos somarem acima do limite inteiro seguro, a mensagem de excesso chama `parseMoneyCents` com um valor que lança erro antes de mostrar a validação. Somar em `bigint` e devolver erro de campo com o valor formatado pelo formatador de agregados. O banco continua rejeitando a soma acima do saldo.

Validação física por Cássio e integração à `main` seguem pendentes. NEG-03 depende das decisões D-07 e D-22.

## Revisão do contrato inicial NEG-03 · 11/12/2026

Checkpoint `d4adbac`, publicado em `feat/neg-03`, com CI `48856597173` verde. O Codex reexecutou 11 testes focados e a checagem de tipos. Antes de liberar a integração, o AGY corrige dois pontos de integridade.

1. `src/domain/exchanges.ts:1295` usa a data de entrega quando o caixa da revenda tem valor e a data efetiva está ausente. Preservar a origem e as datas dos recebimentos, inclusive parciais, e manter o resumo monetário separado da cronologia.
2. `src/domain/exchanges.ts:680` agrupa duas origens nulas como se as peças viessem do mesmo lote. Para várias unidades entregues no recorte aprovado, exigir uma aquisição conhecida em comum. Preservar a linhagem da unidade entregue numa troca individual.

## Reavaliação do contrato NEG-03 · 11/12/2026

O Codex conferiu `4ff65d7` em `origin/feat/neg-03`, reexecutou 16 testes focados e a checagem de tipos e confirmou o CI `48875901176` verde. Datas reais por movimento, deduplicação de recebimentos de kit, sinalização de kit misto e rastreabilidade de origem fazem parte do contrato. Ambos os P1 do checkpoint foram fechados. Backend e interface liberados em branches de trabalho separadas. O aceite funcional exige novo parecer no App integrado.

## Primeira revisão da base visual D-21 · 11/12/2026

Checkpoint `d3741d8` em `origin/feat/visual-base`, CI `48875375555` verde. O Codex verificou o diff restrito a `src/index.css`, reexecutou o build e inspecionou as capturas dos dois temas. Antes de integrar, Claude ajusta a descrição de cobalto para índigo e reforça o contraste do contorno dos campos que dependem dele para serem reconhecidos. Aceite físico pendente.

## Reavaliação da base visual D-21 · 11/12/2026

Checkpoint `2a98bed` publicado em `feat/visual-base`, com CI `48876885799` verde. O Codex reexecutou 19 testes de App/tema e o build. A descrição de tema agora corresponde ao índigo e os contornos comuns ganharam contraste nos dois temas.

**Correção exigida antes de integrar.** As regras globais em `src/index.css:114` se sobrepõem à borda semântica de campos inválidos usada no Financeiro. Em Chromium com o CSS de produção e as classes do campo real, a base mantém o contorno âmbar do campo inválido com e sem foco. Na alteração, o campo inválido fica neutro sem foco e índigo quando focado. Claude deve preservar o destaque de erro, refazer a verificação no caso real e manter a melhora de contraste para campos válidos.

### Aceite técnico da base visual D-21

O Codex conferiu `9a95f6d8523bb73bda6a67577ed014cf9c9fc254` em `origin/feat/visual-base` e o CI [48878132733](https://github.com/Cassio06/hardware-manager/actions/runs/48878132733). Reexecutei o build e confirmei pelo CSS de produção no Chromium que campos inválidos mantêm a borda âmbar após foco por Tab e um indicador de foco sólido de 3 px nos dois temas. Claude confirmou o mesmo estado na tela Financeiro com serviço sintético e período invertido. O incremento visual está aprovado para integração em `feat/neg-03` com autoria preservada e CI do SHA combinado. Validação física e integração estável pendentes.

## Revisão do leitor local MIG-01

O Codex conferiu o contrato `fc222de` e encontrou leitura de todos os arquivos antes do limite de tamanho. O checkpoint `58f7b7f` em `origin/feat/mig-01-preparacao` inclui `parseBrowserMigrationBatch`, que aplica limites por metadados antes de abrir cada arquivo, lê sequencialmente e isola falha de leitura. Reexecutei 12 testes focados e a checagem de tipos. A interface deve usar essa entrada e preservar a prévia das planilhas válidas mesmo quando um arquivo do lote falhar. Falta o teste pelo App integrado com arquivos sintéticos.

## Aceite técnico da NEG-03

Checkpoint integrado `90f16bda6a98971c6066dd979cb11b6116f8c3d9` em `origin/feat/neg-03`. O Codex verificou o SHA remoto, executou `git diff --check` contra `bd43660` e reexecutou 79 testes focados de App, interface, domínio e serviço. Na revisão de código, conferiu a distinção de caixa compartilhado em kits, as datas efetivas e a situação física da cadeia. No [CI 48889212605](https://github.com/Cassio06/hardware-manager/actions/runs/48889212605), passaram 278 testes unitários, 17 suítes de integração e upgrade em Supabase e os quatro E2Es FIN-01, NEG-01, NEG-02 e NEG-03. O E2E de Trocas cobre CA-09/10/51, navegação a partir de outras áreas e recuperação após perda de resposta sem duplicação. O teste também confirmou a borda de erro do Financeiro e o foco nos dois temas com a base visual D-21 integrada.

Parecer aprovado para o recorte autorizado de D-07/D-22. O rateio proporcional tem ajuste manual na revisão, a volta recebida entra uma vez na data efetiva e as revendas reconhecem lucro por competência. O App mostra caixa de kit misto como compartilhado e pode mostrar saldo a receber mesmo com a cadeia fisicamente encerrada. Complementos de D-07 e o indicador definitivo de recuperação de capital de D-22 continuam em aberto. Validação física e integração à `main` pendentes.

## Aceite técnico da MIG-01

Checkpoint integrado `4fe471c9b721c686007c8c3f2803af8b5a1d58ee` em `origin/feat/mig-01-integracao`. O Codex confirmou SHA remoto, `git diff --check` contra `90f16bd` e 71 testes focados de App, interface e leitor. Conferiu a chamada ao leitor com limites e cancelamento, o descarte de resultados após limpar a preparação, o isolamento por usuário e empresa, a seleção explícita de linhas pendentes e a montagem da tela na navegação.

No [CI 48892918655](https://github.com/Cassio06/hardware-manager/actions/runs/48892918655), passaram os 333 testes unitários e de App, build, integração em Supabase e cinco E2Es em Chromium. No E2E de planilhas, o App em 320/390/1280 px aceitou XLSX/CSV sintéticos e isolou o arquivo inválido. Durante a prévia, a auditoria registrou zero chamadas de rede e o estado operacional no Postgres permaneceu igual. A validação em aparelhos físicos, a efetivação e o ensaio com arquivos reais têm etapas próprias.

## Revisão do contrato MIG-02

O Codex conferiu `ff1f19e` em `origin/feat/mig-02`, comparou com a base `4fe471c` e reexecutou 32 testes de confirmação e leitura. O contrato separa prévia e confirmação, preserva proveniência e tipa a recuperação de resposta incerta.

Correção antes de liberar o contrato para UI e backend. O hash de idempotência precisa vincular os dados originais e de auditoria que afetam validação e recibo, além de distinguir o conteúdo do pedido do contexto exibido durante a revisão. O recibo deve unir cada resultado à identidade da linha, inclusive se o pedido mudar de ordem. Planilhas diferentes selecionadas juntas também precisam passar pela detecção de similaridade. O Antigravity recebeu os três casos e os cenários de regressão.

### Reavaliação do contrato

No SHA `c62cfb0ba3ab0900dd46e246aee8a9d52535a24b`, o Codex conferiu o diff e o remoto e reexecutou 39 testes focados. O corretivo vincula versões aos dados auditados e ao contexto apresentado, cruza resultados com a identidade da linha e trata similaridade em seleção conjunta de arquivos. Contrato liberado para implementação paralela. O [CI 48898545585](https://github.com/Cassio06/hardware-manager/actions/runs/48898545585) passou nas verificações de código e integração e falhou no clique de Estoque no E2E de Vendas. A segunda tentativa do mesmo SHA passou em todos os testes. O aceite de MIG-02 exige o App integrado e testes reais das operações de confirmação.

### Revisão integrada da MIG-02

SHA `2246ae883e2f638e23f35fcfa0247434cc5ecce4` em `origin/feat/mig-02`. O Codex verificou o remoto, o diff e 80 testes focados de App, interface, domínio e serviço. O [CI 48905463100](https://github.com/Cassio06/hardware-manager/actions/runs/48905463100) confirmou 407 testes unitários, 65 em Supabase e seis E2Es, incluindo a recuperação após perda de resposta e recarga no App.

**Parecer com correções exigidas.** A identidade de origem precisa impedir uma segunda efetivação entre venda e despesa, inclusive em lotes distintos. A trilha gravada deve conter somente dados cobertos pela validação e pelo hash canônico. Um conjunto de candidatos similar acima de 100 precisa de tratamento coerente e sem aceitação implícita. A interface deve oferecer consulta paginada aos lotes já registrados e acesso aos detalhes após recarga normal. Antigravity recebeu a correção de persistência e Claude recebeu a consulta de histórico. A integração será reavaliada no SHA corrigido.

## Aceite técnico da MIG-02

SHA `4a059bdce045fc2bfab4408636f6baec7e720255` em `origin/feat/mig-02`. O Codex confirmou o SHA remoto, o diff limpo e 79 testes focados de domínio, serviço, conflitos e histórico. Conferiu a origem única no banco entre vendas e despesas, a rejeição de campos extras, os estados de cobertura de candidatos e a navegação de histórico. No [CI 48909851771](https://github.com/Cassio06/hardware-manager/actions/runs/48909851771), passaram 456 testes unitários, 68 integrações e upgrades em Supabase e seis E2Es Chromium. O histórico após recarga mostra o lote e suas fontes com valores conferidos no banco. O snapshot de caixa, estoque e vendas operacionais ficou idêntico antes e depois.

Aceite técnico para o recorte de histórico legado confirmado. Os testes de integração cobrem origens cruzadas, concorrência, upgrade com dados sintéticos válidos e mais de 200 candidatos. Um banco de testes anterior à migração 001800 com origens cruzadas já duplicadas exige conciliação antes de aplicar o upgrade. A validação física, o ensaio com arquivos reais e as políticas abertas de D-11/D-18 seguem em etapas próprias.

## Aceite técnico da NEG-04

O SHA `c17427e013163c5535042f735625ffa670d5f475` está publicado em `origin/feat/neg-04`. O Codex confirmou a referência remota, o diff limpo e 50 testes focados de App, ajustes, Estoque e Financeiro. O [CI 48921112637](https://github.com/Cassio06/hardware-manager/actions/runs/48921112637) concluiu com sucesso. O incremento cobre 677 testes unitários, 92 testes em Supabase e sete E2Es Chromium. A revisão confirmou a conexão do estoque às ações de devolução, a limpeza dos marcadores por sessão, a trilha de reembolsos e recuperações em Trocas e a separação do resultado gerencial e do caixa.

Parecer aprovado tecnicamente. O E2E da NEG-04 passa por devolução, cancelamento, reembolso, recuperação de encargo e descarte. Avaliação e revenda foram exercitadas por RPC e conferidas no banco e no App. A perda de resposta com F5 foi exercitada no reembolso. O descarte foi reconciliado sem recarga. Os reembolsos e recuperações da interface são lançados diretamente na venda, com vínculo à origem do pagamento ou encargo, sem apontar para um ajuste isolado. A validação física dos fluxos e a integração à `main` permanecem pendentes.

## Revisão do contrato MIG-03

O Codex confirmou `265fca05d54fe8f7e0a22f69f9b8161efab3efa8` em `origin/feat/mig-03`, conferiu o diff e reexecutou 62 testes focados. A implementação de gravação aguarda três correções no contrato. O hash de revisão precisa abranger o contexto que altera a prévia. O vínculo de estoque deve distinguir a unidade existente dos dados da planilha e seus efeitos. A conciliação precisa sinalizar cobertura incompleta e oferecer ação quando o conjunto de candidatos superar o limite. O Claude Backend recebeu os cenários de regressão. Corte e valores reais seguem pendentes.

## Aceite técnico da prévia MIG-03

Aceitei a prévia integrada no SHA `29278d0` de `feat/mig-03-integracao`. Reexecutei 101 testes do App, da interface, do contrato e do serviço. Confirmei no CI `48929889279` a auditoria de grants, o teste HTTP com Auth e PostgREST, 109 testes de integração e o E2E com Chromium e Supabase em 320 e 1280 px. A revisão cobriu o fuso legado, a consulta do estado só ao entrar na etapa 5, o isolamento quando usuário ou empresa muda e o tratamento de custo indisponível, parcial ou zero.

O aceite é da leitura integrada. A conclusão do marco MIG-03 depende de validar a gravação no servidor. O ensaio privado pertence à MIG-05. A prévia mostra valores na entrega e a presença de ajustes pós-venda, com custo conhecido separado de lacunas.

## Revisão do contrato BI-01

No SHA `0af6216` de `feat/bi-01`, os 12 testes focados passaram na reexecução do Codex. A revisão por diff identificou três pontos a resolver antes da integração.

- Fechamento com atividade e cobertura declarada ausente pode aparecer como completo e entrar no recorde. A elegibilidade precisa exigir cobertura explicitamente completa ou zero de atividade verificado.
- Atribuição de caixa pelo conjunto de linhas filtradas pode tratar um kit de dois lotes como pertencente a um único lote. Use as linhas autorizadas do fato inteiro e mantenha a parcela sem atribuição verificável separada. A recuperação de encargo do kit precisa respeitar a mesma fronteira.
- A série legada ignora filtros sem taxonomia correspondente. O contrato precisa rejeitar esses filtros ou deixar o recorte explícito. Para o caixa operacional, indique quais filtros puderam ser aplicados e represente a consulta omitida sem zeros.

O Antigravity retomou os três pontos em `ctx_3cf8fa3bdf31`. O contrato e a integração da BI-01 aguardam a reavaliação do corretivo.

### Reavaliação do contrato BI-01

Em `05af3e2`, os 16 testes de contrato passaram na reexecução do Codex. Liberei os tipos para a interface em paralelo com o serviço de leitura. Antes do aceite integrado, o backend deve usar a mesma atribuição de recuperação de encargo na série e no subtotal por lote, inclusive ao filtrar um kit do mesmo lote por categoria. A API de subtotal só pode inferir origem exclusiva com o conjunto completo de linhas autorizado. As fontes ficam separadas e a visão conciliada depende da abertura efetivada.

### Aceite técnico da consulta integrada BI-01

No SHA `4bd74ec`, reexecutei 112 testes focados da interface, integração do App, fuso, domínio e adaptador. Confirmei o CI `48933725395` verde e o E2E Chromium com Supabase real nas fontes operacional e legada em 320 e 1280 px. O app calcula a janela inicial no fuso da empresa, restaura os filtros no retorno direto dos detalhes e limpa o estado ao mudar de sessão.

O aceite cobre o leitor integrado. A elegibilidade a recordes ainda depende de evidência persistida de período fechado. A visão conciliada continua condicionada às evidências da MIG-03.

## Revisão de coexistência da abertura MIG-03 com o fechamento BI-01

Reexecutei 112 testes focados em `b49a5e6` da efetivação e 34 em `02801b4` do fechamento. Ambos passaram nas respectivas branches. O diff mostrou que a migration de fechamento, aplicada depois da abertura, redefine a consulta e o abandono de comandos idempotentes com uma lista que omite `confirm_opening`. Isso impediria recuperar o recibo ou encerrar uma tentativa incerta da abertura no banco combinado.

O Antigravity prepara a correção aditiva e as provas no banco com as duas migrations em `ctx_ee79be953976`. A integração precisa preservar os comandos anteriores, os dois novos tipos, a autorização e os retornos de reconciliação antes de liberar as confirmações na interface.

Em `5b6d986`, a migration aditiva mantém os dois novos comandos e os 19 anteriores, com isolamento por ator e empresa e guarda de responsável ativo. O teste combinado cobre o recibo, o abandono de tentativa e a autorização nos dois fluxos. Com a coexistência verificada no diff e nos testes locais do Antigravity, liberei o trabalho das interfaces em pastas separadas. O CI combinado `48938302862` ainda estava em andamento. O CI isolado da BI-01 `48936773821` falhou no teste Chromium ao consultar `document.body` antes de a navegação renderizá-lo. A espera foi encaminhada para correção separada.

## Aceite técnico integrado da MIG-03 e da BI-01

Aprovadas tecnicamente em `e6a385cca500130470745c36b115ec044210a9ac`, na branch `feat/mig03-bi01-confirmacoes`. O CI `48942161007` passou nesse SHA com lint, tipos, testes unitários, build, integração em Supabase efêmero e jornadas de abertura e fechamento no Chromium. [CI combinado](https://github.com/Cassio06/hardware-manager/actions/runs/48942161007).

A abertura confirma o conteúdo revisado, recupera o recibo quando a resposta se perde e aborta o envio se a preparação ou a ciência mudar durante a validação. O fechamento exige evidência explícita, permite conferir o histórico e revalida o resultado após mudanças retroativas. Os fluxos preservam o isolamento por empresa, o reaproveitamento da chave em resultado incerto e o resultado gerencial separado do caixa. Foram reexecutados 46 testes focados do combinado antes dos corretivos e 49 após o ajuste da corrida da abertura.

O último commit altera só o teste do marcador de descarte da NEG-04. A prova compara os quatro campos permitidos no JSON com uma chave que contém `450`. Os 11 testes focados de descarte passaram na reexecução independente.

O ensaio com data de corte e saldos reais segue na MIG-05. A visão conciliada da inteligência segue na BI-04. A validação em aparelho físico permanece pendente.

## Revisão dos contratos ALT-01 e BI-02

Na ALT-01, os 55 testes focados passaram em `62c6c43`. O contrato foi liberado para a persistência, seguindo a regra de suspensão de D-08. O registro de alertas e as provas de concorrência e isolamento pertencem ao incremento de backend.

Na BI-02, os 57 testes focados passaram em `8864cbf`. A inspeção encontrou divergência do lucro por competência para ajustes de vendas anteriores e falta de recorte inicial em ajustes sem linha. Encaminhei o corretivo com prova de venda e ajuste em meses diferentes, preservando volume e giro da coorte de venda.

Em `a70a1ca`, reexecutei os 74 testes focados. O lucro total reconhece o ajuste em sua competência e usa a linha original para atribuição. A série fevereiro, março e janela combinada confirma a conservação do resultado. O contrato mantém caixa separado e expõe a lacuna de ajustes sem linha. Evidência ausente ou parcial rebaixa os totais, e o ranking financeiro exige cobertura. A interface foi liberada e o leitor Supabase entrou na fila. [CI do contrato](https://github.com/Cassio06/hardware-manager/actions/runs/48943735129).

O primeiro CI do corretivo da BI-02 expôs esperas ausentes nos testes já existentes da importação e do fechamento mensal. Em `b3f793d`, os testes aguardam a leitura habilitar a próxima etapa e o foco chegar ao painel antes do Escape. Os 1.026 testes passaram localmente e o CI `48944072499` passou integralmente. [CI](https://github.com/Cassio06/hardware-manager/actions/runs/48944072499).

No backend ALT-01, reexecutei 68 testes unitários em `08f0073`. Em Supabase efêmero, reproduzi um aviso que permanecia aberto após a saída concorrente de uma unidade. O corretivo `0c7ae1e` protege as unidades candidatas à criação, retoma unidades bloqueadas em avaliação posterior e preserva a resolução pela transação de saída. Os 19 testes focados de integração e upgrade passaram, incluindo as duas ordens de concorrência. A tarefa da interface inclui a revisão independente do corretivo. [CI do corretivo](https://github.com/Cassio06/hardware-manager/actions/runs/48944886113).

A interface BI-02 em `c99ef2f` passou nos 59 testes focados reexecutados. Em `f4f68bd`, a navegação da Inteligência preserva a visão mensal e consulta os rankings na primeira visita à área. A seleção permanece enquanto se alternam as duas áreas. A montagem recebe o serviço por injeção. Os 1.086 testes, os tipos e o build locais passaram. O leitor Supabase e o E2E integrado estão pendentes. [CI da preparação](https://github.com/Cassio06/hardware-manager/actions/runs/48945503297).

O CI ALT-01 de `0c7ae1e` passou a integração de banco e parou no E2E NEG-02 ao clicar em um detalhe do Estoque antes de o botão ficar disponível. Em `6ee57f1`, a espera limitada procura o botão visível e habilitado. A prova isolada confirmou um único clique após a chegada do botão. [CI atualizado](https://github.com/Cassio06/hardware-manager/actions/runs/48945646032).

A BI-02 com serviço real foi integrada em `059d3e5`. O leitor `97314ce` verifica a cobertura inicial antes da primeira página, preserva a verificação final e usa a migration `20261212050000`. O merge `0d6d844` aplica a ALT-01 em `20261212040000` e preserva a auditoria dos dois módulos. No banco efêmero conjunto, 31 testes de integração e upgrade passaram. Os 241 testes focados e a jornada BI-01/BI-02 no Chromium passaram em duas empresas, a 320 e 1280 px, sem erro de console. A revisão independente do App em `0d6d844` passou sem bloqueios.

O ajuste `70a213d` mostra o motivo da cobertura por competência e reforça a verificação de datas, escopo e leitura no navegador. Os 48 testes de interface e a checagem dos tipos passaram. O CI atualizado valida a jornada após esse reforço.

## Aceite técnico da BI-02

Aprovada em `70a213d61dc71a5e60c114284fb864e40eb96779` de `feat/bi-02-integracao`, com parecer independente sem bloqueios no mesmo SHA. O CI completo registrou 1.181 testes unitários e 267 de integração e upgrade. A jornada Chromium conferiu o escopo, a janela de negócio e os volumes de duas empresas, em 320 e 1280 px, além da permanência das contagens e assinaturas auditadas no banco. A factory padrão do App foi exercitada nessa jornada. [CI final](https://github.com/Cassio06/hardware-manager/actions/runs/48947583022).

O aceite cobre os rankings operacionais e legados por fonte, as métricas por competência, o detalhe da coorte e as lacunas de atribuição e cobertura. A verificação em aparelho físico segue no MVP-01. A visão conciliada segue na BI-04.

## Aceite técnico da ALT-01

Aprovada em `e3f5c54b4a7ebb268b8a17458c5a331d0d214c21` da branch `feat/bi02-alt01-integracao`. Reexecutei os 103 testes focados de App e interface e conferi o diff integrado. O CI passou com 1.284 testes unitários, 267 de integração e upgrade e as jornadas Chromium. [CI final](https://github.com/Cassio06/hardware-manager/actions/runs/48956722505).

A avaliação inicial alimenta o contador e preserva a sessão por empresa. A jornada passou pela suspensão, reavaliação, políticas por categoria, capital com valores parciais, saída por venda e nova avaliação no ciclo aberto pela devolução. A revisão independente do SQL confirmou a proteção nos dois ordenamentos concorrentes de avaliação e saída.

A venda e a devolução foram executadas pelas RPCs na preparação da jornada. O navegador conferiu os efeitos na fila, no estoque e no detalhe. O atalho de categoria usa a busca textual existente do Estoque e pode encontrar menções à categoria em outros campos. Unidades temporariamente bloqueadas entram na próxima avaliação. A validação em aparelho físico segue no MVP-01.

## Aceite técnico da BI-03

Aprovada em `acde274ade1de4086be4b6fea9a27981e8f03f54` de `feat/bi-03-integracao`. O CI passou com 1.392 testes unitários, 279 de integração e upgrade, auditoria de permissões, build e jornadas Chromium. A revisão independente confirmou a montagem e o corretivo de foco sem bloqueios. [CI final](https://github.com/Cassio06/hardware-manager/actions/runs/48959512658).

O painel compara lucro, ROI, recuperação do desembolso e cobertura do contratado. A data efetiva de caixa permanece registrada. A liberação comprovada do saldo do sinal determina a primeira data em que ele pode cobrir o investimento e participar do encerramento financeiro. A lacuna de data mantém a pendência. A prova do Supabase cobre CA-09/41/51, parcelamento, retenção, conversão, caixa compartilhado, ausência de custo e custo zero.

A jornada no Chromium, a 320 e 1280 px, abriu fichas de duas empresas, conferiu valores e escopo nas chamadas e restaurou seleção e foco após navegar até a aquisição. A prova de visualização usa lotes em andamento. O ranking de lotes encerrados foi validado na integração de banco. O leitor usa preço anunciado para projeção e mantém caixa compartilhado sem rateio quando não há prova. Validação em aparelho físico segue no MVP-01.

## Validação do Painel integrado BI-04

O recorte operacional foi verificado em `feat/bi-04-integracao` no SHA `eb7fd82b5f2a9e57df04f970bec51931af7f9adb`. O [CI 48975011796](https://github.com/Cassio06/hardware-manager/actions/runs/48975011796) passou com lint, tipos, build, 1.481 testes unitários, 287 testes de integração e as 12 jornadas no Chromium com Supabase efêmero.

A jornada BI-04 exercitou 320 px, comparação sem consulta adicional, competência e janela de caixa independentes, exportação JSON do recorte, detalhe do ranking com a categoria preservada e retorno ao Painel. A visão mensal recebeu o mesmo filtro de origem e período. A prova isolou duas empresas e preservou os registros operacionais. A exportação em CSV foi verificada na suíte de componentes.

A revisão apontou consultas tardias na saída da sessão, filtro insuficiente no atalho de encargos e perda de arquivos na troca do destino inicial da abertura. Os corretivos preservaram os rascunhos, filtraram encargos independentemente do recebimento e cancelaram as requisições restantes de ranking quando o recorte ou a sessão muda. A prova da MIG-03 passou pelo atalho de Aparência do novo Início.

A contagem de aceite integral permanece pendente da posição patrimonial e da cobertura do caixa de abertura. A visão conciliada admite meses pós-corte apenas quando a leitura prova a ausência de legado naquele mês. O pré-corte sem revalidação e as competências atravessadas pelo corte ficam sinalizados e fora do total. A validação física segue no MVP-01.

## Evidências de cada revisão futura

| Campo | Registro esperado |
|---|---|
| Identificação | Tarefa, branch, base, alvo, PR quando houver, data e revisor |
| Parecer | Aprovado, aprovado com observações, mudanças exigidas ou bloqueado |
| Achados | Severidade, arquivo/linha, comportamento, passos de reprodução seguros, impacto e correção esperada |
| Verificações | Critérios cobertos, ambiente, comandos, resultados e verificações pendentes com motivo |
| Publicação | SHA e branch confirmados, situação do push, limitações e encaminhamento |

P0 cobre risco crítico de segurança, corrupção, perda ou duplicação. P1 cobre regra obrigatória ou regressão relevante. P2 cobre melhoria com impacto não bloqueante justificado. Registre a correção no prompt de retorno e vincule o novo SHA quando houver reavaliação.
