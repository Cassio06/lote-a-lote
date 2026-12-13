# MIG-02 · Importar venda antiga sem custo (D-11) e explicação do custo na tela

**Base:** `feat/bi04-fechamento`. **Executor:** Codex `gpt-6.3-astra`, high. **Revisão:** Claude Opus.
**Decisão:** D-11, aprovada em 12/12/2026: no histórico das planilhas, custo ausente fica ausente, nunca zero.

## A. Venda histórica sem custo

Hoje uma venda antiga sem custo não pode ser confirmada: `legacy_sales_records.unit_cost_cents` e `total_cost_cents` são `not null` (`20261211001700`), a confirmação exige o custo (`src/migration/confirmationDomain.ts` ~2017) e a tela pede para preencher ou deixar em revisão.

1. Permita confirmar a linha com custo ausente por uma escolha explícita do usuário ("Não sei quanto custou"), por linha e em lote para as linhas selecionadas. Receita, data e produto continuam obrigatórios. Em branco sem escolha continua pendente. Zero continua exigindo confirmação própria.
2. Banco: migration nova com custo nulo permitido e uma marca de ausência declarada. As constraints garantem que custo nulo e marca andam juntos, que o total é nulo quando o unitário é nulo e que zero confirmado e ausência são excludentes. As linhas já gravadas não mudam.
3. RPC de confirmação, prévia de efeitos, duplicidade, conciliação, histórico de lotes, abertura (MIG-03), leitores legados e relatório da prévia: confira todos os usos do custo. Duplicidade não trata ausente como igual a zero nem como igual a outro ausente sem os demais sinais. Lucro, margem e ROI ficam indisponíveis ou parciais, com contagem; a receita permanece.
4. Idempotência e versão do contrato: recibos antigos continuam recuperáveis.

## B. Explicação do custo no Estoque

Na lista (`InventorySection.tsx`, ~1590–1600 e ~1705) e na ficha (`InventoryItemDetailView.tsx`, ~915), uma peça no segundo ciclo explica o total com o custo original, e a conta não fecha. Use a base do ciclo (`cycleBaseCostCents`), como no CSV, deixando claro que ela inclui os custos herdados.

## Provas

- **Unitárias, integração e E2E da importação:** custo ausente declarado, em branco sem escolha, zero confirmado, lote misto, reenvio idempotente, isolamento A/B e dados anteriores à migration.
- **Estoque:** primeiro e segundo ciclo com base + diretos = total na tela.
- `npx tsc -b`, `npx eslint .`, `npx vitest run src`, `npm run build` e os E2E MIG-01, MIG-02 e MIG-03.
