# FIN-05 · Desfazer o pagamento de uma despesa

Migration: `20261218110000_fin05_settlement_reversal.sql`.

## Por que

Hoje, quando uma despesa geral (inclusive DAS, garantia e fixa) é marcada como paga por engano, não há como desfazer. Isso ficou registrado como limitação na GAR-02. Cássio precisa corrigir sem apagar o histórico.

## Escopo

1. Antes de tudo, leia como a baixa é gravada hoje: `record_financial_settlement`, as obrigações e `cash_entries` das despesas gerais da FIN-03 e da GAR-02. Siga o padrão de estorno que já existe em `opening_settlements` (`reversal_of`, `unique (reversal_of)`).
2. Crie a RPC idempotente `reverse_financial_settlement(company_id, idempotency_key, settlement_id, reason)`:
   - grava um lançamento de estorno ligado ao original, com o mesmo valor e sinal contrário no caixa, na data de hoje (ou na data informada, nunca anterior à da baixa);
   - a obrigação volta a "a pagar" com o saldo correto;
   - o motivo é obrigatório, com no mínimo 5 caracteres;
   - recuse estornar duas vezes, estornar um estorno e estornar uma baixa de outra empresa;
   - recuse baixas que não sejam de despesa geral (recebimento de venda e pagamento de compra ficam fora), com uma mensagem clara.
3. Ajuste os leitores que somam pagamentos ou caixa para considerar o estorno: obrigações, caixinhas e reserva (FIN-04), DRE/BI que contem despesas pagas, exportação CSV e conciliação. Use a lista de comandos da conciliação e o mesmo padrão de "patches com contagem conferida" usado na CMP-01 (`20261217150000`): procure o trecho exato e confira que ele aparece o número esperado de vezes antes de substituir.
4. Tela: na despesa paga (Financeiro → obrigação/despesa), uma ação "Desfazer pagamento" com confirmação e campo de motivo. Depois, o histórico mostra "Pagamento desfeito em dd/mm: motivo".

## Critério de pronto

- Testes SQL:
  - o caixa volta ao valor anterior;
  - a obrigação volta a "a pagar";
  - o comando repetido é idempotente;
  - o duplo estorno é recusado;
  - a baixa de outra empresa é recusada;
  - o recebimento de venda é recusado;
  - a baixa pode ser feita de novo depois do estorno.
- Testes unitários da ação e do histórico.
- Conferência em 320 px.

## Regras comuns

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
