# NEG-04 · Vendas e Financeiro: evidências da migration 002000

Base `4a059bd`, estoque integrado de `e61e07b` (001900). A migration `20261211002000_neg04_sale_adjustments_and_refunds.sql` nasceu como rascunho do Antigravity (`ee26000`) e foi corrigida e validada pelo Claude Code após a suspensão por cota. Esta nota registra o que foi provado e o que segue aberto. Não substitui o [contrato](NEG-04-CONTRATO.md).

## Modelo

- `sale_adjustments` e `sale_adjustment_lines`: eventos compensatórios append-only por data efetiva e por linha original. Venda, recebimentos e custo originais não mudam. Uma devolução física por linha vendida, garantida por índice parcial único.
- `sale_refunds`: saída real de caixa (`cash_entries.entry_origin = 'sale_refund'`) ligada a um recebimento (`sale_receipts`) ou a um sinal reaproveitado (`sale_carried_reservation_payments`, com o pagamento original da reserva). Teto cumulativo por origem e por venda sobre o valor bruto pago pelo cliente, sob lock.
- `sale_charge_recoveries`: recuperação de taxa ou frete somente por registro explícito e documentado (entrada de caixa `sale_charge_recovery`), com teto no encargo efetivo. Nada é revertido automaticamente.
- `sales`: contadores monotônicos (`cancelled_receivable_cents`, `adjusted_revenue_total_cents`, `refunded_amount_total_cents`, `charge_recovered_total_cents`, `returned_item_count`). `sale_lines.item_cycle_number` e unicidade `(company_id, item_id, item_cycle_number)`.
- Locks sempre na ordem venda, linhas por `line_order`, unidades por `id`. Idempotência FND-03 para `record_sale_adjustment`, `record_sale_refund`, `record_sale_charge_recovery` e `record_inventory_disposal` nas funções de reconciliação e abandono.
- Leitores atualizados: `query_company_sales`, `get_sale_detail`, `query_company_financial_overview`, `query_company_managerial_result` (nova), recebimento, `confirm_sale` (custo do ciclo vigente), reserva, elegibilidade, `review_exchange`, `confirm_exchange`, `list_exchanges`, `get_item_lineage`, `get_exchange_detail`.

## Validação

Supabase local padrão (`hardware-manager`, portas 54321/54322), `npm run test:integration`: 22 arquivos, 92 testes. `npm test` 471, `npm run lint`, `npm run typecheck` e `npm run build` limpos.

`tests/integration/supabase-neg04-sales.test.ts` cobre CA-36 (sinal, taxa retida, cancelamento sem caixa, estorno em outra competência, reembolsos parcelados por origem, teto, recuperação), CA-16 (kit parcial, corrida da mesma linha, avaliação, reparo, revenda por ciclo, segunda devolução), Trocas com unidade de segundo ciclo, corrida entre reembolso e devolução e entre recebimento e cancelamento, replay, divergência, rollback, tombstone, descarte com custo desconhecido e RLS. `supabase-neg04-upgrade.test.ts` prova o upgrade aditivo desde 001800, RLS, grants e rollback atômico.

## Em aberto

- Recuperação de taxa só entra com crédito documentado; a regra de conferência com o gateway depende de D-07/D-22.
- CI completo e E2E em Chromium aguardam o SHA que integra a interface.
