# NEG-04 · Preparação de estornos, devoluções e descarte

Roteiro técnico para RF-02, RF-05 e RF-08 e critérios CA-16/36. A política gerencial de D-14, o custo em uma eventual reintegração e o reconhecimento de perdas continuam em decisão. Os cenários abaixo especificam invariantes e evidências para qualquer política selecionada.

## Fronteiras do contrato

| Fato | Evidência a preservar |
| --- | --- |
| Ajuste após venda | Evento com motivo, referência à venda original e linhas afetadas, autor, datas e valores de revisão. A venda original e seus recebimentos preservam identidade e valores. |
| Reembolso efetivo | Saída identificável no Financeiro, com data de liquidação, referência ao recebimento ou sinal aplicável e proteção contra reembolso cumulativo indevido. |
| Devolução física | Unidade e ciclo de origem identificados. Ao receber a peça, registrar avaliação antes de torná-la disponível. O novo ciclo preserva origem, série, histórico e datas reais. |
| Descarte | Unidade, ciclo, condição, motivo e data efetiva. A disponibilidade deixa de incluir a unidade. O efeito gerencial depende de D-14, com caixa separado. |

O backend deve prever comandos transacionais com autorização por empresa, validação de versões, bloqueios ordenados e reconciliação idempotente. Cada efeito tem identidade própria e vínculo ao fato que o originou. A interface de revisão lista consequências separadas por estoque, recebível, caixa e resultado, e permite navegar para a venda original.

## Casos e verificações

- **CA-16.** Venda de kit, devolução de uma peça, avaliação e novo ciclo. Conferir que as demais peças da venda preservam estado e origem. Testar corrida entre duas devoluções da mesma unidade e impedir que ela seja reintegrada duas vezes.
- **CA-36.** Venda fechada em um mês, recebimento parcial em outro e devolução e reembolso em datas distintas. Isolar os efeitos de competência, caixa e obrigação de reembolsar. Confirmar que sinal reaproveitado preserva identidade e que nenhuma etapa duplica receita ou recebimento.
- **Estados sem equivalência automática.** Testar reembolso parcial sem devolução física, devolução aguardando avaliação, cancelamento de saldo ainda não recebido e descarte com custo conhecido ou desconhecido. O resultado numérico de cada política pendente passa a constar na matriz após D-14.
- **Reversões em cadeia.** Venda originada de uma troca e venda convertida de reserva. Inspecionar as referências do controle de estoque e do Financeiro e a trilha gerencial sem perder a origem dos pagamentos.
- **Consistência.** Visibilidade por empresa, validação de valores e datas no fuso da empresa, upgrade aditivo, rollback, reenvio e reconciliação após resposta perdida. Comparar linhas, eventos e caixa antes e depois.
- **Integração.** Antigravity define serviços e migrations após o recorte de D-14. Claude implementa a jornada em Vendas/Estoque sobre o contrato publicado. Codex valida os exemplos financeiros, regressões em Trocas e a interface real em desktop e mobile.

Antes de implementar os efeitos gerenciais, registrar em [DECISOES.md](../DECISOES.md) a competência do ajuste, a composição do custo reintegrado e o reconhecimento de perdas. Listar também o tratamento de taxas e sinais descontados quando esses casos entrarem no escopo.
