# MVP-02 · Exportação do estoque em CSV (RF-08 §3.8, RF-02 §3.2)

**Branch:** `feat/mvp02-exportacao-estoque-csv`, criada a partir de `ci/mvp02-restauracao-automatizada` (`abef345`).
**Requisito:** RF-08 pede "Exportação de transações e estoque em CSV". Esta entrega cobre só o **estoque**. As transações do Financeiro ficam para uma entrega separada. Não é exportação integral nem reimportável.

## Decisões técnicas (Opus)

1. **Leitura única no servidor.** `query_company_inventory` limita a 100 itens por página com `offset`, e ler várias páginas não dá uma fotografia consistente. Crie uma migration com a RPC somente leitura `public.export_company_inventory`. Ela recebe os mesmos parâmetros de filtro e ordenação de `query_company_inventory_by_category` (`supabase/migrations/20261212080000_alt01_inventory_exact_category.sql`), incluindo `p_category`, sem `p_limit` e `p_offset`. Tudo é montado num **único `select ... into`**, que corresponde a uma única fotografia.
2. **Mesma autorização.** Use as mesmas guardas da função existente: sessão obrigatória (`42501`), `company_id` obrigatório, membership ativa e validação dos filtros com os mesmos códigos. Use `security` e `search_path` iguais aos da função existente. Revogue de `public` e `anon` e conceda a `authenticated`, no padrão das linhas 478–485.
3. **Teto e nada de CSV parcial.** O teto é de 5.000 linhas. Se o total filtrado passar disso, a RPC retorna `status: 'too_large'` com o `total` e sem itens. A tela mostra "O recorte tem N itens; refine os filtros para exportar até 5.000" e não baixa nada. A UI também não baixa nada se a resposta não trouxer `status: 'ok'` ou se `items.length` for diferente de `total`.
4. **Envelope v2.** `schema_version: 2`, `status`, `company_id`, `business_date`, `timezone`, os filtros ecoados, `sort`, `total`, `max_rows` e `items`.
   O leitor recusa o formato anterior e qualquer linha sem `cycle_base_cost_cents`.
5. **19 colunas.** Use só campos que a lista ou a ficha do Estoque já expõem, sem dado novo. A ordem e os cabeçalhos em pt-BR são:
   SKU; Categoria; Título; Marca; Modelo; Número de série; Condição; Situação; Data de entrada no ciclo; Ciclo; Origem; Tipo de origem; Custo base do ciclo (R$); Estado do custo; Custos diretos (R$); Custo total da unidade (R$); Preço anunciado (R$); Idade (dias); Estado da idade.
   Fora do CSV: IDs internos, `notes`, `created_by`, `recorded_by_source`, `version` e `company_id` nas linhas.
6. **Valores.**
   - Dinheiro sai de centavos inteiros para reais exatos, com vírgula decimal e sem separador de milhar: 123456 vira `1234,56` e 0 vira `0,00`. Use aritmética inteira, nunca float.
   - Ausente vira célula vazia, e a coluna de estado correspondente diz "ausente". Zero declarado aparece como `0,00`, com estado "conhecido".
   - No primeiro ciclo, a base é o custo atribuído da compra. Depois de uma devolução, a base inclui os custos herdados. O total da unidade é a base do ciclo mais os custos diretos do ciclo corrente. Sem lançamentos diretos, a célula de diretos fica vazia. Sem base conhecida, o total fica vazio.
   - Condição e situação usam os mesmos rótulos pt-BR da tela.
7. **Serialização.** Reaproveite `sanitizeCsvCell` e o escape de `src/analytics/bi04Domain.ts` (~4261–4300). Torne `escapeCsvField` exportável ou extraia os dois para `src/app/csv.ts`, sem mudar o comportamento do BI-04. Use `;`, BOM UTF-8 e CRLF, como o CSV do BI-04. Neutralize fórmulas em todo texto livre e use `numeric_or_code` nos valores numéricos. O download usa `src/app/downloadFile.ts`. O arquivo se chama `estoque-<AAAA-MM-DD>.csv`, com a `business_date`.
8. **UI.** Botão "Exportar CSV" na lista do Estoque (`InventorySection.tsx`). Ele usa a consulta **aplicada** (busca, categoria, origem, condição, situação, idade, preço e ordenação), não a página visível. Mostra o estado de carregamento, com o botão desabilitado e `aria-busy`, e mostra os erros de forma discreta, sem a mensagem bruta do servidor. Não faz nenhuma escrita. Siga a direção visual D-21 e as skills de `.claude/skills/` aplicáveis.

A [correção da revisão](MVP-02-EXPORTACAO-CORRECOES.md) invalida a requisição ao sair da lista, encerrar a sessão, trocar de empresa ou mudar a consulta aplicada. Voltar ao recorte anterior permite iniciar outra exportação e não reativa a antiga.

## Provas obrigatórias

- **Unitárias:**
  - serializador com cabeçalhos;
  - escape de `;`, aspas, quebras de linha e espaços nas bordas;
  - fórmulas (`=`, `+`, `-`, `@`, tab, CR, inclusive após espaço);
  - centavos (0, 1, 99, 100, 123456 e um valor grande dentro de `bigint`);
  - zero contra ausente;
  - rótulos de condição e situação;
  - recusa quando `status ≠ ok` ou quando a contagem diverge;
  - o botão usa a consulta aplicada.
- **Integração Supabase** (novo `tests/integration/supabase-mvp02-inventory-export.test.ts`, no padrão de `supabase-est02-inventory.test.ts`):
  - **paridade:** para várias combinações de filtros e ordenações, os itens exportados têm os mesmos IDs, na mesma ordem e com os mesmos valores das páginas concatenadas de `query_company_inventory`;
  - **isolamento:** A não exporta B e um usuário revogado é recusado;
  - **acesso:** `anon` é recusado;
  - **teto:** `too_large` sem itens, testado com o teto atingido por semeadura em lote via SQL ou com um parâmetro interno de teste só se ele não for exposto;
  - **zero contra ausente** no envelope.
- **E2E Chromium:** acrescente uma etapa ao E2E de estoque mais adequado ou crie `scripts/verify-mvp02-inventory-export-app-supabase-e2e.mjs` com etapa no `ci-supabase.yml`. Com dados sintéticos de duas empresas:
  - aplique filtros que resultem em mais de 100 itens (mais de uma página);
  - baixe de verdade o arquivo (`Browser.setDownloadBehavior` ou `Page.setDownloadBehavior`) e leia o CSV;
  - confira a contagem, os cabeçalhos, o BOM, o `0,00` contra o vazio, a fórmula neutralizada e a ausência de itens da empresa B;
  - confira que nenhuma RPC de escrita foi chamada e que o digest das tabelas de estoque ficou igual antes e depois;
  - zero erros de console.

## Pronto quando

`npx tsc -b`, `npx eslint .`, `npx vitest run src`, os testes de integração novos, o E2E novo e `npm run build` passam, todos em Supabase local descartável com stack próprio, encerrado no fim. Faça commits em português (`feat(mvp-02): ...` e `test(mvp-02): ...`) com corpo completo. Não toque em `main`, deploy ou dados reais.
