# FIN-04 · Caixinhas e reserva de imposto

Decisão D-32. Executor: Codex. Revisão, publicação e CI: Claude.

## Objetivo

Separar o dinheiro da empresa em caixinhas, como num banco digital, sem mexer no total do caixa. A principal é a **reserva de imposto**: o app calcula quanto guardar (4% do faturamento, percentual editável) e mostra quanto já foi guardado e quanto falta. O app só registra; nenhum dinheiro de verdade se move sozinho.

## Regras

1. **Caixinhas fixas por empresa:** `tax_reserve` "Reserva de imposto", `warranty_reserve` "Reserva de garantia", `emergency_reserve` "Reserva de emergência", `available_profit` "Lucro disponível". O restante do caixa é o **Caixa livre** (calculado: caixa total atual menos o saldo das caixinhas). Sem cadastro de caixinha nova nesta entrega.
2. **Mover dinheiro** entre Caixa livre e uma caixinha, ou entre duas caixinhas (tabela append-only `cash_box_movements`): valor em centavos > 0, data até hoje no fuso da empresa, origem, destino, motivo opcional (até 500), tipo `transfer` ou `use` ("usei a reserva para pagar algo", sempre de caixinha para Caixa livre). Erro se desfaz com estorno com motivo, histórico guardado, no padrão do FIN-02 (idempotência, RLS forçada, leitura só pelo dono, escrita só por RPC security definer).
3. Movimento entre caixinhas **não cria** `cash_entries` e não muda caixa total, faturamento, despesa, lucro (D-06, D-28), retiradas nem fechamentos.
4. Saldo de uma caixinha não pode ficar negativo (a RPC recusa, com trava por empresa contra corrida). Caixa livre pode ficar negativo se o caixa total cair abaixo das caixinhas; nesse caso a tela avisa "As caixinhas somam mais que o dinheiro em caixa. Revise ou use parte de uma reserva."
5. **Percentual da reserva de imposto:** tabela `tax_reserve_rates` (mês inicial, percentual em pontos-base de 0 a 10000), com histórico; o vigente é o de maior mês inicial ≤ mês consultado. Sem linha cadastrada, não há reserva recomendada. Atalho na tela: "Começar com 4% em janeiro de 2027" (D-31: MEI abre em 01/01/2027). Mudar o percentual vale do mês escolhido em diante.
6. **Reserva recomendada do mês** = percentual vigente × faturamento operacional do mês por competência da venda, já líquido de devoluções e cancelamentos (use a mesma leitura de faturamento mensal que o BI-01 usa; não invente outra regra). Arredondamento para o centavo, meia unidade para cima, por mês.
7. Para cada mês e no acumulado do ano: **recomendado**, **recebido no mês** (dinheiro de vendas que entrou no caixa, base para venda parcelada), **guardado** (entradas líquidas na reserva de imposto no mês, menos estornos), **usado**, **saldo atual** e **falta guardar** = max(0, recomendado acumulado do ano − guardado acumulado do ano + usado acumulado do ano). A tela explica em uma linha: "A recomendação usa o faturamento. Em venda parcelada, guarde conforme o dinheiro entrar."
8. O DAS continua como despesa própria (FIN-03) e **não** é descontado da reserva. Pagar o DAS com dinheiro da reserva é um movimento `use` manual.

## Tela (Financeiro, sem item novo de menu)

- Painel "Caixinhas": Caixa livre e o saldo de cada caixinha; botão "Mover dinheiro"; lista do mês com estorno, como Retiradas e aportes.
- Cartão "Reserva de imposto": mês com navegação; recomendado, guardado, falta guardar, saldo; botão "Guardar o que falta" que abre "Mover dinheiro" já preenchido (Caixa livre → Reserva de imposto, valor que falta); link para alterar o percentual.
- Visual D-26, 320 px para cima, pt-BR simples.

## Restrições

- Migration aditiva depois de `20261217090000`, segura com o app atual no ar. Guardas de patch normalizam `\r\n`.
- Atualize `get_idempotent_command_result` e `abandon_idempotent_command` para os comandos novos.
- Se algum teste existente compara a lista exata de campos ou comandos, atualize-o no mesmo commit (no FIN-03 isso quebrou o CI).
- Dados sintéticos. Commit na branch `feat/fin04-caixinhas-reserva`, sem push.

## Pronto quando

- Integração: RLS entre empresas; movimento não cria `cash_entries`; saldo negativo recusado, inclusive com duas chamadas concorrentes; estorno; idempotência (repetição e payload divergente); percentual com histórico; recomendado com devolução no mês; falta guardar no acumulado.
- Unitários da tela e jornada no navegador em 320, 768 e 1280 px no roteiro E2E do FIN-01.
- Lint, typecheck, `npm test`, build e as integrações que tocam caixa e exportação verdes. CHANGELOG atualizado.
