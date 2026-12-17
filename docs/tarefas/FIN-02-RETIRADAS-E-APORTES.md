# FIN-02 · Retiradas e aportes do titular

Decisão D-29. Executor: Codex. Revisão, publicação e CI: Claude.

## Objetivo

Registrar o dinheiro que passa entre Cássio e a empresa. O caixa muda. Faturamento, despesas, lucro (por peça e por lote), recuperação de lotes e resultado após despesas não mudam.

## Regras

1. **Retirada:** saída de caixa. **Aporte:** entrada de caixa. Centavos inteiros, maior que zero, com data efetiva, forma de pagamento opcional (as de `PaymentMethod`) e observação opcional de até 500 caracteres.
2. Data até hoje, no fuso da empresa. Com abertura confirmada, só datas depois do corte, porque o saldo inicial já contém o que veio antes.
3. Desfazer cria um estorno na mesma data efetiva, com motivo obrigatório. Cada registro aceita um estorno, e estorno não se estorna. Nada é editado nem apagado.
4. Só o proprietário ativo grava e lê. Comando idempotente, com a recuperação de resposta incerta que o Financeiro já usa.
5. Não bloquear retirada maior que o caixa registrado, porque o caixa pode estar incompleto.

## Banco

Uma migration aditiva, depois de `20261213080000`. Siga o padrão de `20261213050000_mig03_opening_settlements.sql` (tabela append-only, RLS forçada, grants, `begin_idempotent_command`, trava de estorno concorrente, recriação da exclusividade de origens).

- Tabela `public.owner_transfers`: `kind` (`withdrawal` | `contribution`), valor, data, forma, observação, `reversal_of`, motivo, ator, comando, `recorded_at`.
- `cash_entries.owner_transfer_id` com FK composta, como em `opening_settlement_id`. Origens novas: `owner_withdrawal` (saída), `owner_contribution` (entrada), `owner_withdrawal_reversal` (entrada), `owner_contribution_reversal` (saída).
- `record_owner_transfer(...)` grava o registro ou o estorno. `query_owner_transfers(p_company_id, p_start_date, p_end_date)` devolve a lista e os totais por mês, líquidos de estorno.
- Atualize as funções que validam ou somam origens. Confira: `query_company_financial_overview`, `export_company_financial_entries`, `query_bi01_operational_dataset`, revisão e confirmação de fechamento, `query_bi03_acquisition_dataset`, `query_opening_cash_position` e `query_bi04_position_components`. Não edite migrations existentes.
- O app publicado precisa continuar funcionando com a migration aplicada e sem registros novos.

## Aplicação

- `src/domain/finance.ts`: origens e rótulos "Retirada do titular", "Aporte do titular", "Estorno de retirada", "Estorno de aporte". Atualize direções e classificadores em `src/analytics/domain.ts` e `bi03Domain.ts` (exclusão própria, sem marcar lacuna em lote nem mês parcial), serviço, tipos e CSV.
- **Financeiro:** botão "Retirada ou aporte" ao lado da ação de nova despesa. Formulário curto: tipo, valor, data (hoje), forma e observação. Texto de apoio: "Muda o caixa. Não conta como venda, despesa nem lucro."
- Bloco "Retiradas e aportes" no Financeiro: total retirado e total aportado do mês, com troca de mês, lista e "Desfazer" com confirmação e motivo. Sem cartão novo no Início e sem item novo no menu.
- Reaproveite os componentes e o visual D-26. Alvos de 44 px e sem estouro a 320, 390, 1024 e 1280 px, inclusive com observação longa e valores altos.

## Provas

- Integração no Supabase: gravação, reenvio idêntico, mesma chave com conteúdo diferente, estorno, dois estornos concorrentes, datas inválidas, outra empresa, anônimo, escrita direta negada e upgrade sobre a linha atual.
- Integração numérica: caixa R$ 2.000,00, retirada R$ 800,00, aporte R$ 500,00, caixa R$ 1.700,00. Desfeita a retirada, R$ 2.500,00. Receita, despesas, lucro por peça, lucro por lote e fechamento idênticos antes e depois. A posição líquida varia igual ao caixa.
- Unidade: classificadores, CSV, formulário, resposta incerta e estados de erro.
- E2E: inclua a jornada em `scripts/verify-fin01-app-supabase-e2e.mjs`, com conferência a 320 px.

## Entrega

- Commits pequenos nesta branch, sem push. Dados só sintéticos. Sem migration em produção.
- Rode testes filtrados durante o trabalho. Antes do último commit, uma vez: lint, tipos, `vitest run` com `VITEST_MAX_WORKERS=4` e build. Diga o que não rodou por falta de Supabase local.
- CHANGELOG com até três linhas. Não altere HANDOFF, DECISOES nem contratos antigos.
- Resposta em até 10 linhas: arquivos, testes, limitações, dúvidas de regra e SHA.
