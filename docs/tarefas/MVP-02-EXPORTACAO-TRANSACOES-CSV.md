# MVP-02 · Exportação das transações do Financeiro em CSV (RF-08 §3.8)

**Branch:** `feat/mvp02-exportacao-transacoes-csv`, criada a partir de `feat/mvp02-exportacao-estoque-csv` (`e888669`).
**Requisito:** RF-08 pede "Exportação de transações e estoque em CSV" e manda "distinguir lançamento esperado de realizado". O estoque já foi entregue. Esta entrega cobre as transações do Financeiro. Não é exportação integral nem reimportável.

## Fontes

- Tela: `src/components/finance/FinanceOverviewView.tsx` e `FinanceSection.tsx`. Serviço: `src/finance/supabaseFinanceService.ts` (~600–640), que chama `query_company_financial_overview` com `p_date_from`, `p_date_to`, `p_origin`, `p_obligation_status`, `p_acquisition_id` e os pares `p_obligations_limit/offset` e `p_cash_limit/offset` (200 cada).
- A definição vigente da RPC é a última `create or replace` em `supabase/migrations/20261211002000_neg04_sale_adjustments_and_refunds.sql` (~4372–4880). Ela tem os blocos `obligations` (~4751) e `cash_entries` (~4790).

## Decisões técnicas (Opus)

1. **Duas bases, dois arquivos, nunca misturados.**
   - **Lançamentos de caixa efetivos** (`cash_entries`): o que entrou e saiu, pela data efetiva. Arquivo `caixa-efetivo-<AAAA-MM-DD>.csv`.
   - **Obrigações previstas** (a receber e a pagar, com o saldo em aberto): arquivo `obrigacoes-<AAAA-MM-DD>.csv`.
   - São dois botões no Financeiro: "Exportar caixa efetivo (CSV)" e "Exportar obrigações (CSV)". Nenhum arquivo soma uma base com a outra. Se a tela mostra projeção, ela não entra no arquivo do caixa.
2. **Leitura única no servidor.** Crie a migration com a RPC somente leitura `public.export_company_financial_entries(p_company_id, p_kind, <mesmos filtros da visão geral>)`, em que `p_kind` é `'cash'` ou `'obligations'`. Ela reproduz **exatamente** os filtros, a ordenação e as guardas da `query_company_financial_overview` vigente para o bloco correspondente, sem paginação, num único `select ... into`. Use o mesmo `security`, o mesmo `search_path`, os mesmos códigos de erro e os mesmos `revoke`/`grant`.
3. **Teto de 5.000 linhas e nada de CSV parcial**, como no estoque: `status: 'too_large'` com o `total` e sem itens. A UI não baixa nada se o status não for `ok` ou se a contagem divergir do total.
4. **Colunas:** só os campos que a tela do Financeiro já mostra para cada base, com cabeçalhos pt-BR e rótulos de origem, direção e status iguais aos da tela. Sem IDs internos, autoria ou notas livres que a tela não exiba. Sugestões, a ajustar ao que a tela mostra de fato:
   - **Caixa:** Data efetiva; Direção (Entrada/Saída); Origem; Valor (R$); Descrição ou referência exibida; Vínculo (aquisição, venda, troca ou reserva, pelo título exibido).
   - **Obrigações:** Tipo (A receber/A pagar); Origem; Competência; Vencimento; Status; Valor original (R$); Liquidado (R$); Saldo em aberto (R$); Vínculo.
5. **Valores.** Centavos inteiros convertidos para reais exatos (`1234,56` e `0,00`), sem float. O sinal segue a coluna Direção: os valores são positivos e a direção diz se é entrada ou saída, sem número negativo, salvo se a tela usar outro padrão. Ausente vira célula vazia, e zero é `0,00`. Datas em ISO. Reaproveite `src/app/csv.ts`, `src/app/downloadFile.ts` e o padrão de `src/inventory/inventoryCsv.ts`. O formato é BOM, `;` e CRLF, com neutralização de fórmulas.
6. **UI.** Os botões usam os filtros **aplicados** na tela (período, origem, status e aquisição), não a página visível. Mostram estado de carregamento com `aria-busy` e erro discreto. Não fazem escrita. Siga a D-21.

## Provas obrigatórias

- **Unitárias:**
  - os serializadores das duas bases;
  - o escape e as fórmulas;
  - os centavos (0, 1, 99, 100, 123456 e um valor grande);
  - zero contra ausente;
  - os rótulos;
  - a recusa quando o status não é `ok` ou a contagem diverge;
  - os botões usam os filtros aplicados;
  - um arquivo nunca contém linhas da outra base.
- **Integração Supabase** (`tests/integration/supabase-mvp02-finance-export.test.ts`):
  - **paridade:** para várias combinações de filtros, cada base exportada tem as mesmas linhas, na mesma ordem e com os mesmos valores das páginas concatenadas da `query_company_financial_overview` (bloco correspondente);
  - **isolamento:** A não exporta B; um usuário revogado é recusado;
  - **acesso:** `anon` é recusado;
  - **teto:** `too_large` com 5.001 linhas e `ok` com 5.000;
  - **distinção:** liquidar parcialmente uma obrigação gera uma linha de caixa efetiva e mantém a obrigação com saldo em aberto, cada uma no seu arquivo.
- **E2E Chromium:** novo `scripts/verify-mvp02-finance-export-app-supabase-e2e.mjs`, com etapa no `ci-supabase.yml`, e dados sintéticos de duas empresas criados pelas RPCs reais.
  - Aplique filtros de período que resultem em mais de 200 linhas no caixa.
  - Baixe de verdade os dois arquivos.
  - Confira contagens, cabeçalhos, BOM, `0,00` contra vazio, fórmula neutralizada, ausência da empresa B e a separação entre efetivo e previsto.
  - Confira que não houve RPC de escrita, que o digest das tabelas financeiras ficou igual e que o console não teve erros.

## Pronto quando

`npx tsc -b`, `npx eslint .`, `npx vitest run src`, a integração nova, o E2E novo e `npm run build` passam em Supabase local descartável com stack próprio, encerrado no fim. Faça commits em português com corpo completo. Não toque em `main`, deploy ou dados reais.
