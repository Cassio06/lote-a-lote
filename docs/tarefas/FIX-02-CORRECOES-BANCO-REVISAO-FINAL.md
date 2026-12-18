# FIX-02 · Correções de banco da revisão final (REV-FINAL-A e C)

Migration: `20261218150000_fix02_final_review.sql`. Corrigir cada item com um teste SQL que falha antes e passa depois. Usar patches de contagem conferida no padrão CMP-01/FIN-05 sobre a definição final atual de cada função.

1. **FEC-01 · comprovante de baixa estornada.** Na busca de comprovante ligado a movimento, ignorar estornos e baixas estornadas. Pagar, anexar o comprovante ao movimento, estornar e pagar de novo sem anexo deve resultar em `attention`.
2. **DOC-01 · conciliação.** Incluir `register_document` e `archive_document` nas listas e na guarda de dono de `get_idempotent_command_result` e `abandon_idempotent_command`.
3. **Faturamento do MEI.** Pela D-33, usar a competência da venda e o valor cobrado (`charged_amount_cents`) menos `revenue_adjustment_cents` das devoluções, sem descontar taxa ou frete. Aplicar a FIS-01, OBR-01 (com nota, sem nota e DASN), FIN-04 e aos itens `mei_revenue` e `tax_reserve` de FEC-01, usando o mesmo mês da devolução e eliminando o alerta falso de reserva depois de devolução tardia.
4. **GAR-02 · data do caixa.** No custo pago na hora, passar `cost_date` em `p_initial_payment_date`. Preservar lançamentos antigos e relatar se os afetados são identificáveis.
5. **Pacote do contador · vendas.** Expor `invoice_issued` em `public.query_company_sales` e preencher “Nota fiscal emitida” em `movimentos/vendas.csv`.
6. **Pacote do contador · compras.** Devolver `supplier_id`, nome do fornecedor se simples e `provenance_note` em `list_company_acquisitions_summary`. Preservar os campos em `normalizeAcquisitionRow` e preencher `movimentos/compras.csv`.
7. **Pacote do contador · contas a pagar.** Devolver `competence_date` em `export_company_financial_entries` e derivar dela o “Período” em `movimentos/contas-a-pagar.csv`. Preservar o formato das exportações fora do pacote.

Trabalhar na própria branch/worktree com dados sintéticos, começar pelo commit exclusivo deste contrato e fazer commit final sem push. Migration aditiva, sem transação própria, com dados existentes preservados. Leituras restritas ao dono e RLS forçada. Escritas por RPC idempotente `security definer`, tabelas append-only e correções por estorno. Dinheiro em centavos (`bigint`).

Em mudanças de interface, usar tema escuro D-26, sem rolagem horizontal em 320 px, com alvos de 44 px ou mais e textos simples em pt-BR. Encaixar nas telas existentes e concentrar complexidade no backend.

Validar com `npm run lint`, `npx tsc -b --noEmit`, `npx vitest run` com `VITEST_MAX_WORKERS=4` (ExchangesSection, OpeningConfirmation, OpeningStep e App.mig03 isolados), `npm run build` e migration em Postgres local descartável. Rodar integrações FIS-01, OBR-01, FIN-04, GAR-02, FEC-01, DOC-01, FIN-05, DRE-01 e PAT-01 e os testes de accountantPackage e financeCsv.

Relatório em até 10 linhas com arquivos, testes e resultados, limitações e SHA. Em caso de decisão de produto em aberto, parar e relatar em três linhas.
