# Handoff

**Atualizado:** 13/12/2026 · Claude (Opus) coordena e revisa. Codex e Claude Sonnet implementam em worktrees próprios.

## Base

- **`main` em `b79c58e`:** inclui a renomeação para Lote a Lote (#4), a largura total (#5), a sessão mantida ao voltar à aba (#6), o VEN-HIST (#7), o VIS-01 (#8) e o logo (#9).
- **Produção:** Supabase `frkpxwkbbulkudmseglt` (São Paulo) e Cloudflare Pages `lotealote.pages.dev`, com cadastro público desligado. Cada PR gera uma prévia na Cloudflare.
- Cada mudança sai de `main` numa branch própria, com PR pequeno (D-20). Integrar exige autorização explícita de Cássio por PR.

## Redesenho D-26 em andamento

| Fase | Área | Estado |
|---|---|---|
| VIS-01 | Casca, cabeçalho e Início | Integrada (#8) |
| VIS-02 | Estoque, Alertas e Ajustes | PR #10 |
| VIS-03 | Aquisições | PR #11 |
| VIS-05 | Financeiro e Inteligência | PR #12 |
| VIS-04 | Reservas, Vendas e Trocas | Em implementação |
| VIS-06 | Importação e login, com botão "Ir para 5. Abertura" | Em implementação |

- As fases não editam `App.tsx`, `index.css` nem `layout/`. Cada uma roda a suíte e os E2E afetados com Supabase descartável próprio.
- **LUCRO-MENSAL:** cartão "Lucro por mês" no Início, do primeiro mês com registro ao atual, somando planilha e app pela leitura `query_bi04_reconciled_months`. O topo "Lucro do mês" usa o mesmo valor sem filtro. Sem abertura ou com falha, mantém o gráfico operacional com "Tentar novamente". Prova: `scripts/verify-lucro-mensal-app-supabase-e2e.mjs`.
- Pendente: RPC `query_dashboard_active_lots` (código do lote, vendidas/total e valor recuperado) para os lotes do Início.
- **LOTES-RECUPERACAO:** o cartão "Lotes ativos" não diz mais "Quitado". Mostra pago, falta pagar, recuperação líquida (caixa) e "Pago já voltou" ou "Pago ainda não voltou" (parcial quando há lacuna), e "Sem pagamento registrado" sem percentual. Só apresentação; `netRecoveryCents` e `principalIncompleteReason` vêm do BI-03 para o destaque.

## Depende de Cássio

- **GitHub Actions bloqueado por cobrança desde 13/12:** os jobs não iniciam ("recent account payments have failed or your spending limit needs to be increased"). Enquanto isso, a validação é local.
- Aplicar a migration do VEN-HIST em produção: `git pull` e `npx supabase db push --remote`.
- Concluir a abertura real: confirmar a aquisição "PC 2080 Super (Restante)", registrar a reserva da memória de 32 GB (sinal de R$ 500) e trocar a senha do app.
- Ativar os segredos do backup no R2 e testar a restauração. Fazer o aceite físico no celular, no PC e no notebook.

## Limites conhecidos

- O CSV de contas a receber não inclui os saldos da abertura.
- A posição líquida completa existe só para o dia atual. As fotografias históricas ficam para a MIG-04, após o MVP (D-17).
- Após o MVP: EST-04 (fotos) e a exportação completa reimportável.
