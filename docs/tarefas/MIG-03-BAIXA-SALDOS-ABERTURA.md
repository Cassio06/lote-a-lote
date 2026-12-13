# MIG-03 · Baixa dos saldos de abertura a receber e a pagar

**Base:** `feat/bi04-fechamento`, depois do Fechamento 2. **Executor:** Codex `gpt-6.3-astra`, high. **Revisão:** Claude Opus.
**Motivo:** `opening_balances` é selado e não aceita baixas. Com valor aberto na abertura, `notLinkedToSettlements` deixa a posição líquida (D-23) incompleta para sempre.

## Regras

1. O registro da abertura continua selado. A baixa é um fato novo, append-only, ligado ao saldo e, quando houver detalhe (`opening_balance_items`), obrigatoriamente a um item. Sem detalhe, a baixa é contra o total.
2. Aceita baixa parcial. A soma nunca passa do valor do item ou do saldo, inclusive com duas sessões concorrentes.
3. A data efetiva é posterior à data de corte e não futura, no fuso da empresa. O caixa da abertura já inclui tudo até o corte.
4. Cada baixa gera um movimento de caixa na mesma transação: entrada para a receber, saída para a pagar. **Não altera receita, custo, despesa nem lucro**, porque o fato econômico é anterior ao app. O extrato e o CSV de caixa mostram uma origem própria, com rótulo claro.
5. Erro é corrigido por estorno com motivo, que devolve o saldo e lança o movimento inverso. Siga o padrão de correção que já existir no Caixa; se não houver nenhum, use um evento de estorno próprio.
6. Posição líquida: use valor original menos baixas válidas até a data da posição. Com isso, saldo de abertura deixa de bloquear a cobertura. Confira que caixa e saldo não contam o mesmo dinheiro duas vezes e que datas anteriores mostram o saldo daquela data.

**Fora do escopo:** perdão ou perda de dívida sem pagamento (decisão de produto), juros, e edição ou reabertura da abertura.

## Entrega

- Migration nova com tabela, RLS e RPCs idempotentes, e versão nova da leitura da posição. A prova de caixa da abertura (v4) deve continuar válida com a nova origem.
- Em Finanças, lista dos saldos de abertura em aberto com valor original, baixado e restante, ação de registrar recebimento ou pagamento e histórico com estorno. Vencimento desconhecido continua desconhecido.
- Os CSVs de contas a receber e a pagar ganham esses saldos se o formato atual comportar sem ambiguidade. Se não comportar, relate e mantenha o texto de apoio correto.

## Provas

- **Integração:** com e sem detalhe, parcial, total, excesso recusado, data até o corte recusada, concorrência, reenvio idempotente, estorno, isolamento entre empresas e lucro inalterado.
- **Posição:** antes, durante e depois da baixa, o total líquido não muda quando o dinheiro entra ou sai; a cobertura fica completa.
- **E2E** da jornada, incluído no CI, e E2E de MIG-03 e FIN-01 sem regressão. `npx tsc -b`, `npx eslint .`, `npx vitest run src` e `npm run build`.

## Decisões de implementação e limites

- A coordenação confirmou que a posição completa D-23 (`query_bi04_position_components` v3) continua restrita ao dia da empresa. Estoque, vendas e obrigações atuais não representam datas passadas. O Painel soma o restante a receber da abertura e desconta o restante a pagar, separados das contas operacionais. A fotografia original permanece disponível para conferência.
- Em Financeiro, a consulta por data (`query_opening_settlements`) cobre do corte até hoje, inclusive, e devolve os saldos com a prova de caixa da abertura v4 no mesmo snapshot. A consulta de dias anteriores é somente leitura. Fotografias patrimoniais históricas continuam na MIG-04.
- O estorno corrige integralmente a baixa na mesma data efetiva. O histórico preserva os dois eventos, o motivo, o autor e o instante de registro. A soma válida em qualquer dia exclui o par corrigido. A gravação usa o isolamento padrão do PostgREST e serializa as tentativas por saldo.
- O CSV de caixa distingue recebimento, pagamento e seus estornos. O de contas a pagar inclui a abertura sem filtro de origem ou aquisição, respeita a situação e preserva mês sem dia ou vencimento desconhecido. O de contas a receber continua exclusivo das vendas. As colunas de data da venda, comprador e valor cobrado não descrevem um saldo anterior ao corte, que pode até agregar várias vendas.
- A jornada em `scripts/verify-mig03-confirm-app-supabase-e2e.mjs` usa a empresa com custo conhecido para conferir o líquido antes da baixa, após recebimento parcial, pagamento integral e estorno. Na outra empresa o custo ausente mantém o total incompleto.
