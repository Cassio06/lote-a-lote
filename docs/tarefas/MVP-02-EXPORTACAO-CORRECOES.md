# MVP-02 · Correções da revisão independente das exportações CSV

**Base:** `feat/bi04-fechamento`. **Executor:** Codex `gpt-6.3-astra`, high. **Revisão:** Claude Opus.
**Origem:** revisão independente de `abef345..a993bfc`, com os achados conferidos no código.

## Correções

1. **Download tardio (P1).** Em `InventorySection.tsx` (~268–312) e `FinanceOverviewView.tsx` (~292–340), sair da tela, encerrar a sessão ou trocar de empresa ou de recorte precisa invalidar a requisição em andamento: nenhum download, nenhum `setState` e nenhuma expiração de sessão a partir de resposta antiga. Use um identificador por requisição, invalidado no cleanup do efeito e compatível com o StrictMode. Voltar ao recorte original (A→B→A) não pode deixar o botão travado em carregamento nem aceitar a resposta da requisição antiga.
2. **Contas a receber (P1, RF-08).** `financial_obligations` só guarda contas a pagar, então uma venda de 100 com 40 recebidos exporta 40 no caixa e omite os 60 previstos. Acrescente um terceiro arquivo, `contas-a-receber-<AAAA-MM-DD>.csv`, com o botão "Exportar contas a receber (CSV)".
   - Use a mesma fonte e a mesma regra dos recebíveis operacionais de vendas que já alimentam a posição do Painel (`query_bi04_position_components`), por venda, com ajustes, devoluções e cancelamentos aplicados. A soma do arquivo sem filtros bate com esse componente na mesma data.
   - Colunas, só com dados que a ficha da venda já mostra: Data da venda; Comprador; Descrição; Valor cobrado (R$); Recebido (R$); Saldo a receber (R$); Vencimento, se existir; Situação.
   - Saldos a receber de reservas e da abertura (MIG-03) não entram: são previsões de outra natureza. Diga isso no texto de apoio do botão.
   - Se um filtro da tela não se aplicar aos recebíveis, diga isso na interface em vez de ignorá-lo em silêncio.
   - Mesmas guardas, fotografia única, teto de 5.000 e recusa de arquivo parcial das outras bases.
3. **Custo após devolução (P2).** Num ciclo maior que 1, o CSV do estoque mostra o custo atribuído original ao lado de um total calculado sobre a base do ciclo (por exemplo, 600 + 20 = 670, com 50 herdados). Exporte "Custo base do ciclo (R$)" (`cycle_base_cost_cents`) no lugar de "Custo atribuído (R$)", de modo que base + diretos = total em toda linha com custo conhecido. Confira se a lista e a ficha do Estoque têm a mesma incoerência; se tiverem, relate sem corrigir.

Use migrations novas (`create or replace`), sem editar as publicadas. Se o conteúdo do envelope mudar, o leitor recusa o formato antigo.

**Mantido de propósito:** as 19 colunas do estoque e o nome `contas-a-pagar`. Atualize os dois contratos originais para refletir isso e o item 3.

## Provas

- **Unitárias:** desmontar durante a exportação, trocar de empresa e A→B→A, com a promessa resolvida depois, nas duas telas e para sucesso, erro e sessão expirada.
- **Integração:** venda parcialmente recebida (100/40/60), quitada, ajustada e devolvida; paridade com o componente do Painel; isolamento A/B, revogado, `anon`, privilégios e teto; peça no segundo ciclo com reparo herdado e novo (base + diretos = total).
- **E2E:** estenda os dois E2E de exportação com o download de contas a receber e com a saída da tela durante uma resposta retida, sem arquivo baixado.
- `npx tsc -b`, `npx eslint .`, `npx vitest run src` e `npm run build`.
