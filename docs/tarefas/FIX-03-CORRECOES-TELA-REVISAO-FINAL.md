# FIX-03 · Correções de tela da revisão final (REV-FINAL-B)

Só frontend, sem migration. Faça cada item com teste quando houver comportamento a testar.

1. `src/finance/supabaseFinanceService.ts:816`: a frase "a operação financeira pode já ter sido gravada" aparece só quando falha uma **gravação**. Quando falha uma leitura `query_*`, use "Não foi possível carregar agora." com "Tentar de novo".
2. `src/components/dashboard/DashboardSection.tsx:590`: "Tudo em dia" só olha as reservas. Inclua contas a pagar vencidas ou a vencer em até 7 dias, com destaque para o DAS. Se não der, troque o texto para "Reservas em dia".
3. `src/analytics/supabaseAnalyticsService.ts:590`: erro 500 mostra "internal server error". Troque por uma mensagem fixa em português.
4. `src/components/sales/SaleComposer.tsx:237`: na venda rápida com nota "Sim", a revisão antes de confirmar deve mostrar a linha da nota fiscal.
5. `src/components/dashboard/MonthlyProfitCard.tsx:220`: sem saldo inicial, tire o "Tentar novamente", porque não houve erro.
6. `src/components/finance/CashBoxes.tsx:101`: em 320 px, valor em dinheiro não pode quebrar no meio (`whitespace-nowrap` e `tabular-nums`, empilhando o rótulo).
7. `src/components/finance/ManagerialResultPanel.tsx:287`: rótulo em dobro em 320 px.
8. Alvos de toque com no mínimo 44×44 em `ExpensePanels.tsx:81`, `FiscalRevenuePanel.tsx:91` (link "Limite do regime") e `MeiObligationsPanel.tsx:94`.
9. Foco depois de ação: em Liberar (`useInventoryQuickActions.tsx:410`), Mover dinheiro (`CashBoxes.tsx:87`), DAS (`ExpensePanels.tsx:121`) e Compra rápida (`AcquisitionsSection.tsx:498`), mova o foco para o título ou para o aviso de resultado.
10. Textos técnicos na tela (IDs, UUIDs, "append-only", "fingerprint") em `AcquisitionDetailView.tsx:1088,1967,1993`, `SaleDetailView.tsx:357`, `ObligationDetailView.tsx:794` e `MonthEvidencePanel.tsx:171`: esconda ou traduza para linguagem simples.
11. `src/finance/pendingFinanceController.ts:237`: ao criar o DAS ou outra despesa fixa, diga "Despesa fixa salva.", e não "Despesa atualizada.".
12. `SaleDetailView.tsx:252`: parcela vencida deve dizer "Previsão vencida em dd/mm/aaaa".
13. `ObligationDetailView.tsx:413`: "Mês de referência" no formato mm/aaaa. Em `src/analytics/types.ts:160`, corrija a pontuação ("…para recorde. Os meses…").
14. `MonthClosingChecklist.tsx:38`: seguir um atalho da lista e voltar não pode perder a conferência nem a justificativa já digitada. Guarde a justificativa por mês e empresa enquanto a sessão durar.

Rode os testes das telas afetadas e confira em 320 px.

## Regras comuns (valem para as três tarefas do dia)

- Trabalhe na própria branch e worktree, só com dados sintéticos. Faça commit sem push. Comece com um commit que só contém este contrato.
- Migration nova somente com a versão indicada no contrato. Ela não leva `begin;` nem `commit;` próprios, preserva os dados existentes e é aditiva. Leituras ficam restritas ao dono e a RLS forçada. Escritas passam por RPC `security definer` idempotente (`internal.begin_idempotent_command` e `complete_idempotent_command`). Tabelas são append-only, e correção é feita por estorno.
- Dinheiro sempre em centavos (bigint).
- Interface no tema escuro D-26, sem rolagem horizontal em 320 px, com alvos de no mínimo 44 px. Textos em pt-BR simples, sem jargão contábil, porque o usuário não é técnico.
- Princípio do projeto: complexidade no backend, simplicidade na tela. Não crie menus novos; encaixe nas telas que já existem.
- Antes do commit final:
  - `npm run lint`;
  - `npx tsc -b --noEmit` (é este que o CI usa; `-p .` não checa nada);
  - `npx vitest run` com `VITEST_MAX_WORKERS=4`, rodando isolados os timeouts conhecidos de ExchangesSection, OpeningConfirmation, OpeningStep e App.mig03;
  - `npm run build`;
  - se houver SQL, aplique a migration num Postgres local descartável e rode os testes de integração afetados.
- Relatório final em até 10 linhas: arquivos, testes com resultado, limitações e SHA. Se depender de decisão de produto, pare e relate em 3 linhas.
