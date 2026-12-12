# BI-03 · Desempenho das aquisições

Referências principais em RF-11 §3.11.3, §4.3 e CA-09, CA-41 e CA-51 do Documento Mestre. A consulta é por empresa, lote e recorte, com competência do resultado separada da data efetiva do caixa.

## Bases dos indicadores

| Indicador | Evidência |
| --- | --- |
| Capital contratado | Valor histórico da aquisição. Obrigações de principal em aberto aparecem separadamente. |
| Principal pago | Desembolso de aquisição efetivamente confirmado até a data de referência, incluindo parcelas liquidadas. |
| Recuperação líquida | Entradas líquidas posteriores atribuíveis à cadeia, incluindo voltas recebidas, menos devoluções e despesas efetivas atribuíveis. O principal pago é usado como referência de comparação. |
| Lucro realizado e ROI | Eventos reconhecidos e ajustes gerenciais das vendas e trocas com atribuição comprovada. O ROI exige custo completo e positivo. |
| Capital e projeção | Custo conhecido de itens e descendentes remanescentes e valor estimado de saída, com cobertura explícita e premissas da projeção. |

O painel mostra a recuperação em relação ao principal pago, quando positivo, e o progresso sobre o capital contratado, quando comprovado. A data de recuperação do desembolso segue o §4.3 e corresponde ao primeiro dia em que a recuperação líquida cobre o principal positivo efetivamente pago até aquele dia. O histórico acompanha nova parcela, devolução e despesas atribuíveis que possam reduzir essa cobertura.

Em compras a prazo, mostre também as obrigações remanescentes e a data de cobertura do capital contratado. Essa data pode alimentar o ranking comparável de prazo quando a base contratada estiver provada, com rótulo próprio e histórico de perda de cobertura. A recuperação exclui sinais que ainda possam ser devolvidos. Contraprestações em itens exigem valor histórico atribuído e rastreável. Na falta dele, a comparação definitiva apresenta cobertura insuficiente.

## Comparabilidade

- O lote fica fisicamente aberto enquanto houver unidades ou descendentes em estoque. Com saída total e pendências, apresenta encerramento físico e saldo financeiro. O encerramento financeiro exige que as pendências atribuíveis também estejam liquidadas.
- Os rankings definitivos comparam lotes financeiramente encerrados e com evidência compatível para a métrica. A comparação por prazo exige a data de recuperação comprovada. Lotes em andamento mantêm uma visão própria de realizado, capital, projeção e pendências.
- Na linhagem, deduplicar cada entrada de caixa pelo identificador persistido. Uma venda de kit com linhas de múltiplas origens só contribui ao caixa de cada lote quando existir atribuição comprovada. O lucro pode usar a alocação por linha já existente.
- Mostrar recorte, base de cada métrica e registros excluídos. Custo desconhecido, data ausente e pendência de atribuição ficam visíveis no detalhe. Empates usam critério explícito e determinístico.

## Provas do contrato

1. CA-09. A volta entra uma vez em caixa. GPU e fonte reconhecem respectivamente R$ 855,56 e R$ 119,44 nos meses das suas revendas. Antes da última revenda, a fonte segue no estoque e o caixa acumulado validado é R$ 2.250,00.
2. CA-51. Uma volta de R$ 300,00 e uma revenda recebida de R$ 900,00 cobrem o custo de R$ 1.000,00. O lucro de R$ 200,00 pertence à competência da revenda.
3. CA-41. Entre dois lotes fechados, ordenar por lucro, ROI e prazo. Um terceiro lote aberto mantém a projeção fora da ordenação definitiva. Abrir o detalhe de cada posição.
4. Compra parcelada. Registrar a evolução do principal pago, o contratado, o saldo da obrigação e a data do primeiro cruzamento. Conferir também uma devolução que reduz a cobertura.
5. Venda a prazo sem estoque remanescente. Mostrar encerramento físico e recebível em aberto. Cobrir custo zero, custo desconhecido, kit misto e sinal ainda devolvível.

## Ordem da implementação

Primeiro, contrato puro com centavos exatos e testes sintéticos. Reaproveitar a linhagem da NEG-03 e os eventos de ajuste da NEG-04. Depois, leitor com fatos de origem e estados de cobertura, interface de desempenho com detalhe rastreável e teste integrado no navegador.
