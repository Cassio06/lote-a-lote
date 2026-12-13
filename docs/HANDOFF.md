# Handoff

**Atualizado:** 13/12/2026 · Claude (Opus) coordena e revisa. Codex e Claude Sonnet implementam em worktrees próprios.

## Base

- **`main` em `858587d`:** inclui a renomeação (#4), a largura total (#5), a sessão ao voltar à aba (#6), o VEN-HIST (#7), o logo (#9) e o redesenho D-26 completo (#8, #10–#12, #14, #15).
- **Produção:** Supabase `frkpxwkbbulkudmseglt` (São Paulo) e Cloudflare Pages `lote-a-lote.pages.dev` (atenção: `lotealote.pages.dev` é um site de terceiros), com cadastro público desligado. Cada PR gera uma prévia na Cloudflare.
- Cada mudança sai de `main` numa branch própria, com PR pequeno (D-20). Integrar exige autorização explícita de Cássio por PR.

## Redesenho D-26 (concluído em 13/12/2026)

| Fase | Área | Estado |
|---|---|---|
| VIS-01 | Casca, cabeçalho e Início | Integrada (#8) |
| VIS-02 | Estoque, Alertas e Ajustes | Integrada (#10) |
| VIS-03 | Aquisições | Integrada (#11) |
| VIS-05 | Financeiro e Inteligência | Integrada (#12) |
| VIS-04 | Reservas, Vendas e Trocas | Integrada (#15) |
| VIS-06 | Importação e login, com botão "Ir para 5. Abertura" | Integrada (#14) |

- As fases não editam `App.tsx`, `index.css` nem `layout/`. Cada uma roda a suíte e os E2E afetados com Supabase descartável próprio.
- Pendente: RPC `query_dashboard_active_lots` (código do lote, vendidas/total e valor recuperado) para os lotes do Início.

## Depende de Cássio

- **GitHub Actions bloqueado por cobrança desde 13/12:** os jobs não iniciam ("recent account payments have failed or your spending limit needs to be increased"). Enquanto isso, o workflow é reproduzido localmente antes de cada integração (#10–#15 passaram inteiros em 13/12).
- Conferir em Auth → URL Configuration que Site URL e redirect usam `https://lote-a-lote.pages.dev`, sem `lotealote.pages.dev`.
- Concluir a abertura real: confirmar a aquisição "PC 2080 Super (Restante)", registrar a reserva da memória de 32 GB (sinal de R$ 500) e trocar a senha do app.
- Ativar os segredos do backup no R2 e testar a restauração. Fazer o aceite físico no celular, no PC e no notebook.

## Limites conhecidos

- O CSV de contas a receber não inclui os saldos da abertura.
- A posição líquida completa existe só para o dia atual. As fotografias históricas ficam para a MIG-04, após o MVP (D-17).
- Após o MVP: EST-04 (fotos) e a exportação completa reimportável.
