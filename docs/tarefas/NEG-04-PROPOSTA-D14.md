# D-14 · Proposta para estornos, devoluções e descarte

Proposta aprovada por Cássio para implementar a NEG-04. Base técnica verificada em `4a059bd`. Os invariantes e o roteiro de testes estão em [NEG-04](NEG-04-PREPARACAO.md).

| Decisão | Regra proposta | Exemplo de conferência |
| --- | --- | --- |
| Competência do estorno | Registrar ajuste no mês da data efetiva confirmada do estorno, vinculado à venda original. Uma devolução física, um desconto posterior e um reembolso são fatos distintos. O ajuste de venda devolvida considera o custo da unidade efetivamente reintegrada segundo a regra abaixo. | GPU vendida em março por R$ 1.200 com custo de R$ 800. Março mantém o lucro de R$ 400. Se a venda inteira for estornada e a peça reintegrada em abril, o ajuste acumulado para abril é de −R$ 400. |
| Reembolso, saldo e taxas | Cancelar saldo a receber sem mexer no caixa. Vincular cada reembolso à origem do dinheiro e registrar apenas a saída efetiva, na data real. Para o teto, considerar o que o cliente pagou, incluindo sinal líquido reaproveitado, abatendo reembolsos anteriores. Taxas e fretes já efetivos ficam como encargo até uma recuperação explícita e verificada. | Venda de R$ 1.000, sinal aplicado de R$ 200 e recebimento bruto de R$ 300 com taxa retida de R$ 50. Baixar os R$ 500 em aberto não gera caixa. Se a empresa devolver R$ 500 de fato, a perda líquida em caixa fica em R$ 50 enquanto a taxa não for recuperada. |
| Custo da peça devolvida | Na devolução, preservar o custo da unidade da venda original como base do novo ciclo, incluindo custos diretos já incorporados. A peça volta primeiro para avaliação. Gastos diretos novos entram no custo uma vez. Se o custo de origem é desconhecido, a nova base continua desconhecida. | Custo da venda original de R$ 650, novo reparo de R$ 40 e revenda por R$ 850 geram custo de R$ 690 e lucro de R$ 160 na nova venda. |
| Descarte | Registrar motivo e data e reconhecer o custo remanescente como perda gerencial no mês do descarte, sem novo lançamento de caixa. Custo desconhecido gera perda indisponível e cobertura parcial. | Descartar uma peça de custo remanescente de R$ 650 registra perda gerencial de R$ 650. Descartar uma peça de custo desconhecido registra a baixa física e mantém a perda sem valor apurado. |

## Verificações associadas

- Venda em kit com devolução de uma unidade. Preservar os centavos rateados na linha original e o saldo das demais unidades.
- Estorno, entrada em avaliação, reembolso, recuperação de taxa e descarte podem ocorrer em meses distintos. A revisão e o histórico devem mostrar as datas e os efeitos de cada fato. A recuperação de taxa segue a origem real do crédito, sem presumir devolução automática.
- Cancelamento do saldo e nova tentativa de recebimento concorrente devem ser mutuamente consistentes. Reembolso de sinal reaproveitado fica vinculado ao recebimento original da conversão.
- Para revenda após avaliação, usar a identidade da unidade e o ciclo. Auditar os leitores de Vendas e Trocas que hoje associam venda à unidade, incluindo os relatórios de caixa e lucro por origem com mais de uma venda ao longo da vida da peça.
- Implementar por eventos compensatórios com replay idempotente, nunca por reescrita de venda, recebimento ou origem. Critérios CA-16 e CA-36 continuam obrigatórios.

Alternativas debatidas incluem reabrir a competência original, antecipar a recuperação de taxa, estimar um novo custo de estoque e tratar perda só na baixa física. A proposta prioriza a conferência de períodos e o vínculo com fatos documentados. A composição detalhada de descontos e taxas em estorno parcial será derivada dos valores registrados por unidade e validada no contrato depois do aceite.
