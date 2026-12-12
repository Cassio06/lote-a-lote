# MVP-02 · Exportação das transações do Financeiro em CSV (RF-08 §3.8)

**Branch:** `feat/mvp02-exportacao-transacoes-csv`, criada a partir de `feat/mvp02-exportacao-estoque-csv` (`e888669`).
**Requisito:** RF-08 pede "Exportação de transações e estoque em CSV" e manda "distinguir lançamento esperado de realizado". O estoque já foi entregue. Esta entrega cobre as transações do Financeiro. Não é exportação integral nem reimportável.

## Fontes

- Tela: `src/components/finance/FinanceOverviewView.tsx` e `FinanceSection.tsx`. Serviço: `src/finance/supabaseFinanceService.ts` (~600–640), que chama `query_company_financial_overview` com `p_date_from`, `p_date_to`, `p_origin`, `p_obligation_status`, `p_acquisition_id` e os pares `p_obligations_limit/offset` e `p_cash_limit/offset` (200 cada).
- A definição vigente da RPC é a última `create or replace` em `supabase/migrations/20261211002000_neg04_sale_adjustments_and_refunds.sql` (~4372–4880). Ela tem os blocos `obligations` (~4751) e `cash_entries` (~4790).

## Decisões técnicas (Opus)

1. **Três bases em arquivos separados**, conforme a [correção da revisão](MVP-02-EXPORTACAO-CORRECOES.md).
   - "Exportar caixa efetivo (CSV)" gera `caixa-efetivo-<AAAA-MM-DD>.csv` com entradas e saídas efetivas de `cash_entries`.
   - "Exportar contas a pagar (CSV)" gera `contas-a-pagar-<AAAA-MM-DD>.csv` com as obrigações de `financial_obligations`.
   - "Exportar contas a receber (CSV)" gera `contas-a-receber-<AAAA-MM-DD>.csv` com uma linha por venda de `sales`, inclusive as quitadas e as de saldo cancelado. Os saldos de reservas e da abertura (MIG-03) ficam de fora.
2. **Leitura única no servidor.** A RPC somente leitura `public.export_company_financial_entries(p_company_id, p_kind, <mesmos filtros da visão geral>)` recebe `cash`, `obligations` ou `receivables`. Caixa e contas a pagar reproduzem os filtros e a ordenação da visão geral. Recebíveis seguem a data da venda (entrega), o instante de registro e o ID, em ordem decrescente. Cada chamada usa uma única fotografia, sem paginação, com as mesmas guardas, códigos, `security invoker`, `search_path` e privilégios da visão geral.
3. **Teto de 5.000 linhas.** Acima do teto, a RPC devolve `too_large`, total e lista vazia. A interface recusa base divergente, status diferente de `ok` ou contagem incompleta.
4. **Colunas** em pt-BR, sem IDs internos, autoria ou notas.
   - **Caixa** — Data efetiva; Direção; Origem; Meio de pagamento; Valor (R$); Descrição.
   - **Contas a pagar** — Origem; Situação; Vencida; Descrição; Valor original (R$); Em aberto (R$); Vencimento; Contraparte.
   - **Contas a receber** — Data da venda; Comprador; Descrição; Valor cobrado (R$); Recebido (R$); Saldo a receber (R$); Vencimento; Situação.
   - Na venda, a descrição reúne os títulos das peças na ordem da ficha. O valor cobrado é o original. Recebido inclui o sinal já creditado e os recebimentos brutos. O saldo desconta também a parte cancelada por ajustes e devoluções. Sem filtros, sua soma coincide com `operationalReceivables.remainingCents` de `query_bi04_position_components`. O vencimento é o próximo com saldo após ajustes, ou vazio.
5. **Valores.** Centavos inteiros convertidos para reais exatos (`1234,56` e `0,00`), sem float. O sinal segue a coluna Direção: os valores são positivos e a direção diz se é entrada ou saída, sem número negativo, salvo se a tela usar outro padrão. Ausente vira célula vazia, e zero é `0,00`. Datas em ISO. Reaproveite `src/app/csv.ts`, `src/app/downloadFile.ts` e o padrão de `src/inventory/inventoryCsv.ts`. O formato é BOM, `;` e CRLF, com neutralização de fórmulas.
6. **UI.** Os botões usam o recorte **aplicado**, independentemente da página visível. O período do caixa filtra os recebíveis pela data da venda. O texto de apoio explica as exclusões e que origem, situação das obrigações e aquisição não se aplicam aos recebíveis. Sair da tela, encerrar a sessão, mudar de empresa ou de recorte invalida a requisição mesmo ao voltar ao recorte original. Mostram estado de carregamento com `aria-busy` e erro discreto. Não fazem escrita. Siga a D-21.

## Provas obrigatórias

- **Unitárias:**
  - os serializadores das três bases;
  - o escape e as fórmulas;
  - os centavos (0, 1, 99, 100, 123456 e um valor grande);
  - zero contra ausente;
  - os rótulos;
  - a recusa quando o status não é `ok` ou a contagem diverge;
  - os botões usam os filtros aplicados;
  - um arquivo nunca contém linhas da outra base.
- **Integração Supabase** (`tests/integration/supabase-mvp02-finance-export.test.ts`):
  - **paridade:** para várias combinações de filtros, cada base da visão geral tem as mesmas linhas, na mesma ordem e com os mesmos valores das páginas concatenadas da `query_company_financial_overview` (bloco correspondente);
  - **isolamento:** A não exporta B; um usuário revogado é recusado;
  - **acesso:** `anon` é recusado;
  - **teto:** `too_large` com 5.001 linhas e `ok` com 5.000;
  - **distinção:** liquidar parcialmente uma obrigação gera uma linha de caixa efetiva e mantém a obrigação com saldo em aberto, cada uma no seu arquivo.
- **E2E Chromium:** novo `scripts/verify-mvp02-finance-export-app-supabase-e2e.mjs`, com etapa no `ci-supabase.yml`, e dados sintéticos de duas empresas criados pelas RPCs reais.
  - Aplique filtros de período que resultem em mais de 200 linhas no caixa.
  - Baixe de verdade os três arquivos e verifique a saída da tela com a resposta retida, sem download tardio.
  - Confira contagens, cabeçalhos, BOM, `0,00` contra vazio, fórmula neutralizada, ausência da empresa B e a separação entre efetivo e previsto.
  - Confira que não houve RPC de escrita, que o digest das tabelas financeiras ficou igual e que o console não teve erros.

## Pronto quando

`npx tsc -b`, `npx eslint .`, `npx vitest run src`, a integração nova, o E2E novo e `npm run build` passam em Supabase local descartável com stack próprio, encerrado no fim. Faça commits em português com corpo completo. Não toque em `main`, deploy ou dados reais.
