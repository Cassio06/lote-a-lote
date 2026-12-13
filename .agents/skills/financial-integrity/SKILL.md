---
name: financial-integrity
description: Valida custos, vendas, reservas, trocas, pagamentos, recuperação de capital, lucro e ROI do Hardware Manager. Use em mudanças de cálculo, estoque com efeito financeiro, importação histórica ou reconciliação.
---

# Integridade financeira

- Confira o estado das regras em [Decisões](../../../docs/DECISOES.md). D-04/D-05, D-14 e os complementos de D-06/D-07/D-22 contêm propostas que exigem aceite conforme o cenário.
- Separe competência da compra, competência da venda e datas efetivas de caixa. Cada peça vendida contribui com o próprio resultado em seu mês de venda. Confira a soma acumulada por aquisição e preserve o custo das peças restantes. Uma reserva segue o próprio estado e não gera lucro de venda.
- Preserve a origem das unidades recebidas em trocas. Na troca um por um, conte a volta uma vez no lucro final do mês da revenda. A volta efetivamente recebida afeta recuperação de capital na data do recebimento. Para trocas múltiplas, verifique se o rateio e o reconhecimento foram aprovados antes de validar a fórmula.
- Garanta precisão em centavos, conciliação da alocação com o total, vínculo entre obrigação e pagamentos parciais e atualização atômica. Verifique idempotência em reenvio, concorrência e reimportação. Preserve linha de origem e diferencie zero de valor ausente. Uma competência histórica sem data de caixa não autoriza inventar recebimento, unidade física ou giro.
- Reconcilie lucro, margem e ROI com os eventos de origem. Calcule percentuais agregados sobre os totais pertinentes com denominadores válidos. Sinalize custos incompletos e mantenha projeções e períodos parciais identificáveis.

Consulte somente o trecho afetado das seções 3, 4 e 9 do [documento mestre](../../../DOCUMENTO_MESTRE.md). Escolha casos sintéticos de reconciliação, datas, zero, ausência e duplicação conforme o risco.
