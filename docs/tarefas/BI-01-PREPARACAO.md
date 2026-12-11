# BI-01 · Preparação das métricas mensais

Referências no documento mestre, RF-11 e CA-36/37/43/45/50. A implementação integrada depende de NEG-04, MIG-02 e das definições de D-19. Os testes abaixo usam valores sintéticos.

## Fronteiras de cálculo

- Venda operacional usa a data confirmada de entrega ou saída no fuso da empresa. Somar o resultado das unidades vendidas em cada competência, com custo atribuído uma vez por unidade. A aquisição agrega os resultados das suas unidades por origem e competência.
- Recebimento, sinal, volta e pagamento têm datas de caixa próprias. A conclusão física de uma cadeia e o saldo financeiro aparecem separadamente. A política de recuperação definitiva de capital pertence à BI-03.
- Cada série identifica a proveniência, a cobertura do período e a disponibilidade da métrica. Separe operações do aplicativo e histórico legado. A visão conciliada depende de um vínculo ou corte verificado, conforme MIG-03.
- O recorde considera períodos completos e compatíveis. Mostre empate, mês incompleto e ausência de dados explicitamente. Comparação entre frações de mês exige granularidade diária disponível. O procedimento de fechamento e a composição do resultado após despesas gerais seguem D-19.

## Matriz de aceite

| Caso | Dados de verificação | Resultado esperado |
| --- | --- | --- |
| CA-50 | Duas peças do mesmo PC geram lucro de R$ 500 em março e R$ 1.000 em abril. Recebimentos em datas distintas da venda. | Março R$ 500, abril R$ 1.000 e acumulado de aquisição R$ 1.500, com detalhes de origem e sem redistribuição pela data do caixa. |
| CA-36 | Venda, sinal reaproveitado, recebimento posterior e estorno em outra competência. | Preservar uma identidade por fato. Expor receita e lucro pelo critério de competência aprovado em D-14 e caixa efetivo em sua série própria. |
| CA-37 | Dois meses completos com lucro igual, mês parcial com valor maior e mês sem cobertura. | Destacar os dois meses empatados. O mês parcial aparece como parcial. O mês sem cobertura não contribui com zero ou com recorde. |
| CA-43 | Histórico mensal contém uma linha semelhante a venda já detalhada no App. | Manter fontes visíveis. Visão conciliada exclui duplicidade resolvida e mantém cobertura explícita. Uma linha apenas mensal fica fora de comparação diária. |
| CA-45 | Uma venda com custo não apurado, uma com custo zero confirmado e outra com resultado negativo. | Preservar estados distintos. Resultado negativo continua visível. Métrica que depende de custo ainda desconhecido fica indisponível ou parcial conforme a cobertura. |

## Ordem da entrega

Antigravity prepara o contrato de consulta por empresa, período, fonte, cobertura e precisão, com totais em centavos exatos e links aos registros. Claude consome o contrato para oferecer série mensal, filtros, comparação e estados de cobertura. Codex reconcilia cada total com as operações de origem e verifica os recortes nas duas interfaces. Definições pendentes de D-14 e D-19 ficam fora da versão executável até serem registradas em [DECISOES.md](../DECISOES.md).
