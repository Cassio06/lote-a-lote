# MIG-03 · Preparação da abertura e conciliação

A MIG-02 registra o histórico em tabelas separadas. Esta etapa prepara o estoque físico existente, os saldos de abertura e a evidência de sobreposição entre fontes. A base de implementação será o SHA aprovado de NEG-04. Referências RF-10 §3.10.4, CA-29, CA-31 e CA-43.

## Continuação da abertura após a prévia

A prévia integrada em `29278d0` é a base de trabalho da próxima etapa. Durante a autonomia delegada por Cássio, defini os padrões abaixo para desenvolver e testar a primeira versão da efetivação com dados sintéticos.

- A data de referência representa o fim do dia no fuso da empresa, com corte inclusivo. Um mês que contém o corte permanece separado até conciliação, sem inferir dia para o legado mensal.
- A primeira versão tem uma abertura por empresa, com recibo auditável. Uma correção posterior exige evento compensatório próprio.
- Caixa, a receber e a pagar exigem conferência independente. A versão inicial tem um caixa por empresa, sem saldo negativo de abertura. Zero depende de confirmação. O detalhamento a receber e a pagar é opcional e precisa fechar exatamente com o total.
- Unidade reservada permanece em revisão. O vínculo de uma peça existente preserva os valores cadastrados. O vínculo entre venda legada e operacional é de um para um. Divergência fica pendente e as duas fontes continuam disponíveis.

Estes padrões guiam o código em branch de desenvolvimento. O ensaio privado exige os valores efetivos dos saldos e a data real de corte, fornecidos por Cássio.

## Fronteiras

- **Corte.** A abertura tem data de referência, escopo da empresa, fonte e responsável. Competência mensal basta para o histórico, mas não permite atribuir uma operação a um lado de uma data de corte no meio do mês. Períodos cruzados ficam pendentes até conciliação explícita.
- **Estoque.** A prévia lista unidades físicas a criar e candidatas a vínculo com itens existentes. Manter identidade por unidade, separar itens disponíveis de reservados e em avaliação, preservar custo/data desconhecidos e proteger contra reimportação ou vínculo em empresa diferente.
- **Saldos.** Registrar separadamente caixa, contas a receber e contas a pagar da data de abertura. Os valores são uma fotografia conciliada. Vendas, recebimentos e despesas anteriores que já compõem essa fotografia não geram caixa novamente.
- **Consolidação.** Vínculo ou decisão sobre sobreposição mantém as duas fontes consultáveis. Históricos ainda não conciliados ficam fora da visão consolidada e visíveis na própria fonte. Guarda de gravação e reexecução usa os padrões existentes de revisão, idempotência e auditoria.

## Cenários mínimos

| Critério | Prova |
| --- | --- |
| CA-29 | Linha mensal sem dia nem pagamento não vira parcela, movimento de caixa ou tempo de giro. Mês atravessado pelo corte exige conciliação. |
| CA-31 | Seleção parcial de estoque com unidade já existente, custo zero confirmado e custo ausente. Saldos separados por natureza e sem recriar recebimentos anteriores. Reenvio e concorrência sem duplicar unidades ou saldos. |
| CA-43 | Venda detalhada e candidata legada semelhantes preservam a origem. O mesmo fato aparece uma vez na visão conciliada. |
| Integridade | Duas empresas, valores em centavos, consistência após rollback, perda de resposta, upgrade e uso no celular. Executar com fixtures sintéticas. |

Antigravity prepara o modelo de abertura e o contrato de conciliação. Claude adapta a prévia de importação e apresenta o resumo dos efeitos. Codex revisa corte, proveniência e totais antes do aceite. Data de corte e valores reais serão definidos antes do ensaio privado em MIG-05.
