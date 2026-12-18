# FEC-01 · Fechamento do mês ampliado

O fechamento mensal do BI-01 já tem evidência e histórico. Antes de fechar, o dono precisa ver o que falta conferir, em linguagem simples.

## Escopo

- RPC de leitura `query_month_closing_checklist(company_id, year, month)`, exclusiva do dono. Cada item traz situação (ok, atenção ou bloqueio), quantidade e atalho para resolução.
- Conferir vendas sem custo, compras sem custo distribuído, contas a pagar vencidas ou sem pagamento no mês com destaque para o DAS (OBR-01), contas a receber em aberto, despesas sem categoria (FIN-03) e vendas sem situação de nota fiscal (atenção).
- Sinalizar despesas pagas sem comprovante e compras sem nota ou comprovante (DOC-01) apenas como atenção. Sinalizar reserva de imposto abaixo do percentual configurado (FIN-04) e unidades em teste há mais de 30 dias (CMP-01).
- Mostrar faturamento do mês e acumulado frente ao limite do MEI (FIS-01), com atenção acima de 80%, e o resultado do mês com as lacunas do DRE-01. Reaproveitar as divergências do fechamento atual.
- Bloqueio impede fechar. Atenção exige marcar “Conferi e quero fechar assim” e informar justificativa curta. Gravar no histórico pelo fluxo idempotente existente, usando o campo de observação se disponível ou a tabela append-only `period_closing_acknowledgements`.
- Preservar correção auditável e informar “Mês fechado. Correções ficam registradas com motivo.”
- Agrupar os itens no fluxo existente em “Precisa resolver”, “Vale conferir” e “Tudo certo”, com atalhos. Após fechar, oferecer “Gerar pacote do contador” se EXP-01 estiver na main. Caso contrário, deixar o ponto de extensão e registrar no relatório.

## Aceite

- Testes SQL sintéticos de cada item e isolamento entre empresas, idempotência da justificativa e fechamento impedido por bloqueio.
- Testes da tela para agrupamento, atalhos e justificativa obrigatória, com conferência em 320 px.
- Lint, `npx tsc -b --noEmit`, Vitest com `VITEST_MAX_WORKERS=4` e execução isolada dos timeouts conhecidos de ExchangesSection, OpeningConfirmation, OpeningStep e App.mig03. Build e integração das migrations em Postgres descartável.

## Restrições

- Branch e worktree próprios, dados sintéticos e commits locais. Primeiro commit contém somente este contrato.
- Se necessária, migration aditiva `20261218140000_fec01_closing_checklist.sql`, sem begin ou commit próprios. Leituras do dono, RLS forçada, escritas por RPC security definer com begin e complete idempotentes. Dados preservados, tabelas append-only e correção por estorno.
- Dinheiro em centavos (bigint). Tema escuro D-26, 320 px sem rolagem horizontal, alvos de 44 px e pt-BR simples. Sem menus novos.
- Relatório em até 10 linhas com arquivos, testes, limitações e SHA. Decisão de produto em aberto encerra a execução com relato em três linhas.

## Classificação aprovada

Compras com rateio pendente e tratável bloqueiam, assim como os bloqueios existentes. Venda sem custo, compra de custo desconhecido, contas a pagar (inclusive DAS), contas a receber, despesas sem categoria e as demais lacunas do contrato exigem conferência e justificativa. O faturamento mantém a regra de atenção acima de 80%.

A justificativa tem até 300 caracteres e usa a observação do fechamento. Os itens de contas em aberto usam os saldos atuais vinculados ao mês, inclusive os saldos de abertura a partir do mês do corte. O faturamento acumulado usa o fim do mês selecionado como referência.
