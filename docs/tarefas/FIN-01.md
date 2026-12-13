# FIN-01 · Contas a pagar, despesas e caixa

Implemente em `feat/fin-01` a partir do checkpoint que introduz este documento em `origin/feat/est-03`. Use RF-01, RF-08, seção 4.1 e CA-12/14/18/21 do [documento mestre](../../DOCUMENTO_MESTRE.md). Leia a [decisão de trabalho para FIN-01](../DECISOES.md#decisão-de-trabalho-para-fin-01--11122026). Use o modelo previsto de obrigações, liquidações e caixa, com migrations aditivas e os contratos transacionais já aprovados.

## Entrega

- **Compra e frete.** Preserve o valor contratado dos itens e a data de competência. Registre separadamente o frete direto, quando declarado. Na primeira alocação, some o frete à base distribuível uma vez quando ele for adicional ao valor contratado e deixe isso claro na revisão. Preserve os custos já confirmados. Dados de compras anteriores devem continuar legíveis. Abertura de obrigações sobre compras existentes exige confirmação explícita e preserva dados ausentes.
- **Obrigações e pagamentos.** Registre o valor devido, vencimento quando informado, origem e saldo em aberto. Permita pagamentos efetivos totais ou parciais com valor, data e vínculo, sem exigir um vencimento fictício nem presumir quitação. Pagamento não muda valor contratado, frete nem alocação. Exiba separadamente compras, saldos, pagamentos e datas. Separe frete a terceiro de saldo ao fornecedor quando houver obrigações distintas.
- **Caixa e despesas.** Exiba saídas efetivas e total líquido dos movimentos registrados, com filtros de data e origem. Separe valores previstos. Permita despesa geral registrada com descrição, valor e situação de pagamento, sem imputar custo a uma peça. Permita liquidar gasto direto já registrado na EST-03 mediante vínculo à fonte. A liquidação gera caixa uma vez e mantém o custo direto existente. Sem dados de saldo inicial conciliado, rotule o total como movimentos registrados. Vendas, recebíveis, estornos, importação de abertura e múltiplas contas seguem as tarefas próprias.
- **Integridade.** Grave pagamento e saída de caixa na mesma transação, com vínculo único entre eles e precisão em centavos. Valide saldo, datas e existência da origem no banco. Bloqueie pagamento acima do saldo sob concorrência. Reuse RLS, acesso por empresa, autoria da sessão e reconciliação após resposta perdida. Preserve o registro anterior e permita tratar retentativas da mesma confirmação sem criar outra saída.

## Aceite

1. Compra de R$ 1.000 com R$ 50 de frete adicional tem base de R$ 1.050. Soma das peças fecha e o valor contratado dos produtos continua R$ 1.000. Teste frete incluído, zero, vazio, alocação pendente, datas distintas e leitura de uma compra da base anterior.
2. Pague em duas etapas com datas diferentes. Confira o saldo depois de cada pagamento, as duas saídas no caixa nas datas corretas e a estabilidade do custo. Exercite compra à vista confirmada, despesa geral, situação prevista e pagamento de custo direto já registrado, sem repetir o custo.
3. Valide no Supabase real rollback, reenvio idêntico sem duplicação, conteúdo diferente para a mesma chave, resposta incerta, dois pagamentos concorrentes que juntos excedem a obrigação e controle de acesso entre empresas. Cubra visitantes, contas sem vínculo e vínculos revogados. Exercite upgrade e regressões de EST-01 a EST-03.
4. Valide pelo navegador o caminho de compra, obrigação, revisão e confirmação de pagamento e detalhe de caixa. Exercite estados de conexão, vazios e erros recuperáveis. Confira desktop e celular até 320 px e informe se houve emulação.

Antigravity implementa, testa e publica a branch de trabalho. Entregue SHA remoto e CI do SHA, evidências específicas, limites e escolhas relevantes. Use dados sintéticos no Supabase local ou efêmero e preserve a skill Caveman no workspace.
