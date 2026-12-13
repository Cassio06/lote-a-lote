# Handoff

**Atualizado:** 13/12/2026 · Claude (Opus) coordena e revisa. Codex implementa pelo Orca em worktree próprio, com o Claude Sonnet como apoio.

## Base

- **VIS-01:** branch `Cassio06/vis-01`, base de revisão `7db69f1`. Codex implementou D-26 (tema escuro, casca e Início). Typecheck, lint, 1941 testes, build e os 19 E2E do CI passaram no Supabase descartável. No PR #8, a nova carga do MIG-01 usa «Limpar preparação» e a leitura acessível do gráfico do Início preserva a largura de 320 px. Aceite e integração ficam com Claude e Cássio.
- O Início usa BI-04/BI-03 e os filtros de idade do Estoque. O resumo de lotes omite código comercial, vendidas/total e valor recuperado em reais, ausentes do resumo BI-04.
- **`main` em `969974f`:** MVP integrado pelo [PR #1](https://github.com/Cassio06/hardware-manager/pull/1) em 12/12/2026, com autorização de Cássio. CI verde no commit integrado `3d6191e`: [push](https://github.com/Cassio06/hardware-manager/actions/runs/49044345932) e [PR](https://github.com/Cassio06/hardware-manager/actions/runs/49044351906). A execução do PR passou na segunda tentativa, porque na primeira o Chrome não abriu em 20 s.
- Daqui em diante, cada mudança sai de `main` em branch própria, com PR pequeno (D-20). O CI não roda em push na `main`.

## Entregue por último

- VEN-HIST (D-27) em `Cassio06/ven-hist`, base `c9e345e`, aguarda revisão de Claude. Vendas consulta planilhas por competência via `query_legacy_sales` (migration `20261213080000`). Rankings combinam nomes exatos de produto e preservam caixa e estoque operacionais.
- VEN-HIST passou em tsc, ESLint, 1970 testes de src, 20 de integração no Supabase descartável e build com aviso de tamanho de pacote.
- Painel com posição líquida (D-23), histórico e mês de transição (D-11 e D-18).
- Importação de venda antiga sem custo, revisada pelo Codex, com três defeitos corrigidos em `7b858f2`.
- Baixa e estorno dos saldos de abertura, garantias básicas (GAR-01) e exportações CSV.
- Backup criptografado, restauração e [guia de implantação](IMPLANTACAO.md). Nada está ativado.

## Próximos passos

1. Deploy de teste com dados sintéticos, pelo guia.
2. Ativar os segredos do backup, fazer a primeira cópia e testar a restauração.
3. Aceite físico no Galaxy S25 Ultra, PC e notebook.
4. MIG-05 com o acervo real: data de corte, conferência e saldos de abertura.

## Depende de Cássio

- Autorização para publicar e contas no Supabase e na Cloudflare. A ativação do R2 é uma assinatura por uso.
- Dívida antiga que nunca for paga conta como prejuízo do mês? Hoje só existe baixa com pagamento.
- Meses antigos podem disputar o melhor mês de lucro? Hoje só entram os posteriores ao corte.

## Limites conhecidos

- O agendamento do backup roda na `main` todo dia e só avisa enquanto os segredos estiverem vazios.
- O CSV de contas a receber não inclui os saldos da abertura.
- A posição líquida completa existe só para o dia atual. Fotografias históricas são a MIG-04, após o MVP (D-17).
- Após o MVP: EST-04 (fotos), volta exata ao cartão do Painel e exportação completa reimportável.
- O E2E da venda sem custo não cobre o caso de total informado na planilha, provado em unitário e integração.
