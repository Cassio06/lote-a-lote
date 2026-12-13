# BI-04 · Fechamento 1: posição líquida aprovada (D-23) e critérios da D-19

**Base:** `feat/bi04-fechamento`. **Executor:** Codex `gpt-6.3-astra`, high. **Revisão:** Claude Opus.
**Decisões:** D-17, D-19 e D-23, aprovadas em 12/12/2026 (`docs/DECISOES.md`, confirmações de 12/12/2026).

## Situação

A posição líquida já é calculada, mas sai marcada como proposta:
- `src/analytics/bi04Domain.ts` (~2590–2645): `d23ApprovalPending: true` e as entradas D-23 e D-17 em `pendingDecisions`; tipo em `bi04Types.ts` (~898).
- `src/analytics/supabaseBi04DashboardService.ts` (~364): o leitor exige `d23.approvalPending === true` e `d23.netTotal === null`.
- RPC `query_bi04_position_components` (`20261212190000`): emite esse bloco `d23`.
- `src/components/dashboard/BusinessPanels.tsx` (~50): selo "Proposta D-23, aguarda aprovação".

## O que fazer

1. **D-23 aprovada.** Posição líquida = caixa + estoque a custo + a receber − a pagar (incluídos os encargos de venda em aberto) − sinais devolvíveis. Retire o estado de aprovação pendente do domínio, dos tipos, da exportação e da tela. O total continua calculado no domínio, a partir de uma única fotografia.
2. **Cobertura.** Total só quando todos os componentes têm cobertura completa. Caso contrário, mostre os componentes e o selo "Total incompleto", com os motivos em linguagem simples. Nunca some preço anunciado ou estimativa de revenda.
3. **RPC.** Se o bloco `d23` precisar mudar, faça uma migration nova com versão de contrato nova. Preserve as guardas, o `search_path`, os grants e a fotografia única. Não edite migrations existentes. O leitor recusa versão desconhecida.
4. **D-17 aprovada.** Retire a pendência. As fotografias (MIG-04) ficam como "após o MVP", sem controle clicável.
5. **D-19 aprovada.** Confira, e corrija só se divergir: lucro e resultado após despesas gerais são métricas separadas; recordes ("melhor mês") só consideram meses fechados; o mínimo padrão é de 3 unidades em rankings de média e percentual, ajustável. Cite arquivo e linha da prova de cada um. Retire textos que ainda chamem essas regras de pendentes.
6. Atualize `docs/tarefas/BI-04-CONTRATO.md` §4.

**Fora do escopo:** histórico e consolidado (D-11/D-18, mês de transição), que são o Fechamento 2, e a baixa dos saldos de abertura. Mantenha os bloqueios deles como estão.

## Provas

- **Unitárias:** cobertura completa com números independentes (500000 + 1200000 + 150000 − 200000 − 30000 = 1620000 centavos); encargos em aberto deduzidos uma vez; posição negativa; cada componente ausente torna o total incompleto; zero declarado não é ausência; estimativa de revenda nunca entra.
- **Integração Supabase:** paridade da RPC, isolamento A/B, revogado, `anon` e privilégios.
- **E2E:** estenda o `verify-bi01` ou o script que já abre o Painel, com total completo e total incompleto, em 320 e 1280 px.
- `npx tsc -b`, `npx eslint .`, `npx vitest run src` e `npm run build`.
