# Gestão das entregas

O Hardware Manager usa **Kanban com marcos de produto**. Cada cartão representa um resultado que Cássio consegue validar. O trabalho segue de forma contínua, com uma conversa curta de prioridades quando um marco termina ou uma decisão bloqueia a próxima entrega. Consulte o [quadro vivo](ESTADO_ATUAL.md#quadro-de-trabalho), os [requisitos](../DOCUMENTO_MESTRE.md) e o [backlog](BACKLOG.md).

## Como o cartão avança

| Coluna | O que acontece | Condição para avançar |
| --- | --- | --- |
| Fila | Cássio prioriza o resultado de negócio. Codex registra dependências, riscos e decisões abertas. | Requisitos suficientes para especificar um incremento. |
| Pronto | Codex define a base Git, os critérios, o contrato e a divisão de arquivos. | Decisões que afetam a entrega resolvidas e testes de aceite identificados. |
| Em execução | Antigravity e Claude implementam suas partes. Podem trabalhar em paralelo com contrato comum e worktrees separadas. | Cada lead informa branch, SHA, testes e limitações. |
| Integração e revisão | Antigravity integra e executa os testes completos. Codex revisa por diff, reexecuta cenários críticos e registra o parecer no SHA integrado. | CI pertinente verde, evidência do fluxo e achados P0/P1 resolvidos. |
| Aceite de Cássio | Cássio valida o comportamento combinado e decide a integração estável. | Aceite registrado. A integração à `main` segue a política aprovada. |
| Concluído | O incremento foi aceito e seu destino, SHA e evidências estão registrados. | O backlog, o changelog e o estado atual refletem a entrega. |

Um cartão bloqueado fica na coluna atual com o motivo, quem resolve e a próxima verificação. Um retorno por correção continua no mesmo cartão. Registre o impacto do defeito, o teste que comprova a correção e o novo SHA.

## Limites e cadência

- Mantenha **uma entrega principal** entre execução e revisão e **uma próxima em preparação**. Backend e frontend da mesma entrega podem avançar juntos. Codex acompanha uma frente por vez. Se a entrega atual depender de um retorno externo, registre a pausa e escolha o próximo item que possa avançar com independência.
- Use uma branch ou worktree por responsabilidade. A entrega só entra em revisão depois de as partes se encontrarem no App ou no serviço esperado. Agrupe correções por causa e dono.
- Se uma cota bloquear o Antigravity, aplique a contingência de [AGENTS.md](../AGENTS.md) sobre o checkpoint existente. Use o [estado atual](ESTADO_ATUAL.md) para retomar em outra sessão autorizada.
- Atualize o quadro quando mudar responsável, bloqueio, etapa ou SHA validado. No fechamento do marco, mostre a jornada funcionando com dados sintéticos e decida o próximo objetivo. Durante a semana, registre apenas eventos que mudem o plano.
- Acompanhe a entrega de jornadas utilizáveis e os bloqueios. Quando estimar percentual, informe quais etapas foram aceitas e o escopo usado na conta. Um cartão pode representar esforço bem diferente de outro.

## Cartão mínimo

Use o [modelo de tarefa](../.github/ISSUE_TEMPLATE/tarefa.md). Registre ID e resultado esperado, responsável, dependências, decisão relevante, referência de base, escopo dos leads, critérios observáveis e evidências. Use um cartão compartilhado para a funcionalidade e subtarefas de backend e UI quando houver divisão de arquivos. O [template de PR](../.github/pull_request_template.md) registra o resultado da integração.

Exemplo na NEG-01. A reserva de R$ 1.500 com R$ 500 recebidos deixa R$ 1.000 em aberto, reduz a disponibilidade e registra R$ 500 no caixa da data efetiva. O teste integrado verifica a liberação do item após o tratamento do sinal e a ausência de duplicações em retentativas. [Escopo da NEG-01](tarefas/NEG-01.md).

## Marcos de produto

1. **Primeira venda completa.** Aceitar NEG-01 e concluir NEG-02. Demonstrar compra, reserva, sinal, venda, recebimento e lucro no período correto.
2. **Operação completa.** Fechar trocas, estornos e devoluções, com rastreabilidade das origens e datas. Avançar a importação conforme as dependências do backlog, incluindo ensaio privado quando autorizado.
3. **Inteligência comercial.** Entregar indicadores e rankings reconciliados com as operações e as fontes, junto aos alertas previstos.
4. **Aceite do MVP.** Validar o PC, o notebook e o Galaxy S25 Ultra, sincronização, exportação e restauração. Cássio decide publicação e ambiente de produção.

## Revisão final do MVP

Execute esta revisão no fechamento de MVP-02, quando as jornadas estiverem integradas e antes do aceite final de Cássio. Parta de um mesmo SHA, com dados sintéticos representativos e um roteiro comum para compra, estoque, venda, reserva, troca, caixa, dashboard e importação. Cada agente percorre o produto inteiro e entrega um parecer próprio com evidências.

| Agente | Ênfase do parecer |
| --- | --- |
| Claude Code | Identidade visual, hierarquia de informação, consistência entre telas, navegação, usabilidade, acessibilidade e responsividade. Usar Opus High na análise e Sonnet High para implementar os ajustes aprovados. |
| Antigravity | Segurança e isolamento por empresa, integridade financeira, sincronização, importação, recuperação de falhas, desempenho e restauração. |
| Codex | Arquitetura, atendimento aos requisitos, regressões, cálculos e coerência entre os fluxos. Conduzir uma única frente de coordenação e consolidar os três pareceres. |

Dê atenção especial ao design no Galaxy S25 Ultra, no PC e no notebook. Compare telas representativas de Início e dashboard, Estoque e Vendas. Observe o que se destaca primeiro, legibilidade, densidade, quantidade de toques, conforto ao usar o teclado e consistência nos temas claro e escuro. Para mudanças relevantes de identidade ou navegação, apresente uma comparação visual a Cássio antes da implementação. Valide as mudanças aprovadas no App e confira as jornadas principais nos aparelhos reais com Cássio.

Consolide cada melhoria com impacto, evidência, responsável e critério de aceite. Resolva os bloqueios e reavalie o SHA corrigido. Registre o que entrar no MVP e o que Cássio decidir encaminhar para evolução, junto com os resultados de teste e o aceite final.
