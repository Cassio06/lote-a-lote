# BI-04 · Fechamento 2: histórico, mês de transição e despesas antigas (D-11 e D-18)

**Base:** `feat/bi04-fechamento`. **Executor:** Codex `gpt-6.3-astra`, high. **Revisão:** Claude Opus.
**Decisões de Cássio, 12/12/2026** (`docs/DECISOES.md`):
- A migração é uma passagem única. Tudo o que está nas planilhas até o corte entra no app, as planilhas são abandonadas e, depois, só o app é usado. Não há período lançado nas duas fontes.
- O corte pode cair no meio do mês. Esse mês soma o histórico até o corte e a operação depois dele, e aparece como **mês de transição**.
- Despesas antigas sem vínculo com peça são despesas gerais do mês: reduzem o resultado após despesas e nunca o lucro de uma peça.
- Ausente continua ausente. Custo zero só vale confirmado.

## Situação

A fonte `reconciled` está bloqueada em `evaluateBi04ReconciledIntersection` (`src/analytics/bi04Domain.ts`) e no contrato BI-04 §3.3: sem leitor mensal, sem revalidação viva, mês atravessado fora dos totais e despesas legadas sem dedução (`query_bi04_precutoff_expenses`, com `deduction.allowed = false`).

## Regra a implementar

Com abertura confirmada em `reference_date` (inclusiva), cada mês consolidado soma:
- **histórico:** `legacy_sales_records` e `legacy_period_expenses` confirmados, de competência até o mês do corte. Registro só com mês, no mês do corte, é histórico, pela regra da passagem única;
- **operação:** vendas, ajustes e despesas gerais do app com data **posterior** ao corte, nas mesmas bases da BI-01.

Meses: antes do corte, só histórico; mês do corte, as duas partes ("Mês de transição", com cada parte à vista); depois, só operação.

**Proteção contra contagem em dobro.** A ausência de sobreposição é conferida, nunca presumida. Se houver fato operacional com data até o corte, ou histórico com data posterior, o mês afetado não mostra total consolidado: mostra o motivo, a quantidade e o caminho para conferir. Exceção: pares já confirmados como a mesma venda na abertura (`opening_overlap_decisions`, `linked`) contam uma vez, sem bloquear, quando os valores coincidem. Os itens de estoque trazidos pela abertura não são fato operacional de venda.

**Cobertura.** Venda histórica sem custo mantém a receita e deixa o lucro do mês parcial, com a contagem do que falta. Nada vira zero. Caixa, giro e sell-through continuam só operacionais.

**Recordes.** "Melhor mês" segue a D-19: só meses fechados no app. Meses históricos e de transição aparecem na série, fora do recorde.

## Implementação

1. Migration nova com uma RPC somente leitura mensal, numa única fotografia: prova da abertura, as duas partes por mês, contagens, coberturas e conflitos vivos. Como lê o estado vivo, ela dispensa comparar com o digest congelado da abertura. Guardas, `search_path`, grants, limites e centavos em texto no padrão das RPCs do BI-04. Não altere tabelas nem constraints existentes: `opening_straddling_months` continua como registro da abertura.
2. Domínio e serviço: a fonte `reconciled` passa a usar essa leitura. Retire os bloqueios e pendências D-11/D-18 resolvidos e os textos "aguarda decisão" correspondentes na análise, no fechamento e na migração. Mantenha as fontes `legacy` e `operational` separadas e sem mudança de valores.
3. Filtros que o histórico não consegue atender (categoria, marca, condição, lote): diga que o consolidado não se aplica ao recorte, sem mostrar um total que ignore o filtro.
4. Painel e exportação: selo "Mês de transição", parte histórica e parte operacional visíveis, e resultado após despesas com as duas origens discriminadas.
5. Registre no contrato BI-04 §3 a regra final e o que deixou de ser lacuna.

Se o código mostrar que alguma regra acima é ambígua ou perde dinheiro de alguma parte, use `ask` antes de escolher.

**Fora do escopo:** baixa dos saldos de abertura, MIG-04 e reabertura da abertura.

## Provas

- **Exemplo independente, com corte em 15/11:** outubro com venda histórica de 900 e custo 600, mais despesa de 70: lucro 300, resultado 230. Novembro com histórico de 500 e custo 300 e, depois do corte, venda no app de 1.000 e custo 700, com despesas de 40 (antiga) e 30 (app): lucro 500, resultado 430. Dezembro só com operação.
- **Casos:** corte no último dia do mês; fato no próprio dia do corte; venda operacional anterior ao corte; histórico posterior; par vinculado com valor igual e divergente; custo ausente e zero confirmado; registro só com mês; ajuste pós-venda depois do corte; despesa cancelada; fato incluído depois da abertura; valores grandes.
- **Integração:** isolamento A/B, revogado, `anon`, privilégios, fotografia única e limites.
- **E2E:** importação sintética, abertura e Painel consolidado com o mês de transição, em 320 e 1280 px, com a exportação batendo com a tela.
- `npx tsc -b`, `npx eslint .`, `npx vitest run src`, `npm run build` e os E2E BI-01, MIG-02 e MIG-03.
