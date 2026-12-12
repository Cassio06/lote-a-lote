# BI-02 · Rankings de vendas, rentabilidade e giro

Referências no documento mestre, RF-11 §3.11.2 e CA-38/39/40/44/45. Reaproveitar a origem por unidade e ciclo, a competência e os ajustes da BI-01 e NEG-04. A implementação integrada parte da BI-01 revisada. Enquanto isso, o contrato e as provas sintéticas podem avançar em branch separada.

## Regras da primeira versão

- **Volume de vendas.** Uma unidade por ciclo efetivamente vendido no recorte. Reservas, propostas, troca sem revenda e cancelamentos não contam. Devolução física efetiva até o fim do recorte retira aquela venda do volume líquido e aparece em contagem própria. Revenda de ciclo posterior tem identidade própria. Descontos e reembolsos sem devolução não criam outra unidade.
- **Giro.** Dias entre entrada conhecida do ciclo e venda efetiva, no fuso da empresa. Excluir data ausente, mensal ou inconsistente, com motivo e contagem. Calcular média e mediana sobre a mesma amostra. A idade do estoque atual é um indicador distinto.
- **Coorte de sell-through.** Contar unidades aptas no começo e entradas que se tornaram aptas durante o intervalo, deduplicadas pela chave empresa, unidade e ciclo. Disponível e reservado pertencem à coorte apta; a reserva isolada nunca entra no numerador. Peças em avaliação ou manutenção entram quando se tornam aptas. Numerador inclui somente vendas efetivas da própria coorte. Saídas em troca e descartes não são vendas. Falta de evidência sobre o começo, entradas ou estados torna a taxa indisponível.
- **Rentabilidade.** Somar o lucro realizado atribuível e os valores exatos antes de calcular lucro por unidade, margem ou ROI. Margem usa a receita líquida positiva; ROI usa o custo pertinente positivo e completo. Exibir cobertura e base quando o resultado é parcial. Custo confirmado em zero, custo ausente e prejuízo válido têm estados distintos.
- **Categorias e modelos.** Usar a taxonomia existente e manter descrição original. Não agrupar variantes de capacidade, VRAM, revisão ou condição por semelhança textual. Sem alias confirmado, conservar a entrada legada no grupo explícito de classificação pendente. Legado mensal confirmado pode contribuir com volume ou valores compatíveis e fica fora do giro e de coortes sem data exata.
- **Amostra.** Começar com três unidades elegíveis como filtro configurável para médias e percentuais. Mostrar a amostra, as exclusões e o efeito do filtro. Uma unidade ainda entra no volume e no lucro total. Explicitar empates e ordenar de forma determinística.

## Aceite

| Caso | Prova |
| --- | --- |
| CA-38 | Kit, reserva, troca, devolução e revenda por ciclo. Conferir unidade efetiva sem contar duas vezes e mostrar exclusões. |
| CA-39 | Girou em 2, 5 e 20 dias. Média de 9 dias e mediana de 5, com 3 elegíveis. Legado sem dia aparece excluído. |
| CA-40 | Receitas e custos diferentes no grupo. Conferir margem e ROI ponderados após agregado e lucro médio por unidade elegível. |
| CA-44 | 10 unidades aptas no início, 5 entradas elegíveis e 9 vendas da coorte. Conferir 9 de 15, 60%, sem duplicação por evento. |
| CA-45 | Custo pendente, custo zero, ausência de venda e prejuízo. Conferir indisponibilidade ou parcialidade e preservar resultado negativo. |

Backend fornece a fonte, o recorte e as evidências agregadas e separa entradas de coorte das exclusões. Frontend apresenta indicadores e amostras sem reconstituir valores financeiros. Execução real e conciliação por fonte ficam para a rodada integrada.
