# D-24 e D-25 · Meses antigos no recorde e perda de saldo de abertura

**Base:** `main`. **Executor:** Codex `gpt-6.3-astra`, high. **Revisão:** Claude Opus.
**Decisões de Cássio, 12/12/2026** (`docs/DECISOES.md`): D-24 e D-25.

## A. Meses antigos no recorde (D-24)

Hoje `evaluateLiveMonth` (`src/analytics/bi04ReconciledMonths.ts`, ~165) só aceita meses posteriores ao corte no "melhor mês".

1. Meses do histórico e o mês de transição também concorrem quando estiverem fechados no app (`closed`), com lucro `available`, sem conflito e sem custo ausente.
2. Confira como o fechamento de um mês histórico ou de transição é gravado e lido (`resolve_bi01_period_closing_state`, fonte `legacy` e `operational`). Se um mês antigo hoje não puder ser fechado no app, relate e use `ask` antes de criar um fluxo novo.
3. Empate, painel, exportação e textos seguem o comportamento atual. Recordes da fonte só operacional ficam como estão.

## B. Perda e perdão de saldo de abertura (D-25)

Parte da baixa dos saldos (`20261213050000_mig03_opening_settlements.sql`).

1. Novo evento em `opening_settlements`: baixa sem dinheiro, com motivo obrigatório, data efetiva posterior ao corte e não futura e valor até o restante. A receber vira **perda**; a pagar perdoado vira **ganho**.
2. Não cria movimento de caixa, nunca. Reduz o restante como uma baixa comum, inclusive na posição líquida.
3. Entra no **resultado após despesas gerais** do mês da data efetiva, discriminado como "Perda de saldo de abertura" ou "Ganho por perdão de dívida". Não altera o lucro das peças, rankings de peça nem o recorde de lucro.
4. Estorno com motivo, no mesmo padrão das baixas, devolve o restante e desfaz o efeito no resultado.
5. Tela: em Financeiro, ao lado de "Registrar recebimento" ou "pagamento", a ação "Não vou receber" ou "Dívida perdoada", com explicação curta e confirmação.
6. Exportações: o CSV de caixa não muda. Leve o evento ao CSV de contas a pagar e à exportação do Painel onde já aparecem saldos ou resultado.

## Regras comuns

Migration nova, sem editar as publicadas. Para funções grandes, troque trechos sobre a definição vigente com guarda de ocorrência única. Comandos idempotentes e recuperáveis, conflito de versão tratado, centavos inteiros, guardas 42501 e grants só para `authenticated`.

## Provas

- **Integração:** A com mês histórico fechado vencendo, empatando e perdendo; mês de transição; mês aberto e mês com custo ausente fora. B com perda parcial e total, perdão, excesso recusado, data até o corte e futura recusadas, concorrência com recebimento, estorno, reenvio idempotente, caixa inalterado, lucro inalterado, resultado do mês alterado, isolamento entre empresas.
- **E2E:** jornada de perda e estorno em Financeiro com o reflexo no Painel, incluída no CI.
- `npx tsc -b`, `npx eslint .`, `npx vitest run src`, `npm run build`, integração afetada e E2E BI-01, MIG-03 confirmação e FIN-01.
