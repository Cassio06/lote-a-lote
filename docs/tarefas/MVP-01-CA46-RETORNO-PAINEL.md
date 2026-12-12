# MVP-01 · CA-46: retorno do ranking ao Painel preservando origem e consulta

**Branch:** `test/mvp01-ca46-retorno-painel`, criada a partir de `test/mvp01-recuperacao-preco` (`343b05a`).
**Critérios:** CA-46 (atalhos e detalhe de ranking no celular, com navegação intuitiva e dados corretos) e MVP-01 (jornada em aparelho móvel).

## Lacuna

`scripts/verify-bi01-app-supabase-e2e.mjs`, em `verifyDashboard` (linhas ~440–512), roda em 320 px móvel (linha ~1138). O teste aplica o recorte de competência e categoria, abre "Abrir ranking (Maior lucro total)" e "Ver cálculo de GPU" e volta com "Voltar ao Painel". Na volta, ele confere apenas o chip de categoria. Não confere:

1. que a competência aplicada (`Competência de` / `até` = `competenceKey`) continua valendo;
2. que o Painel mostra o mesmo valor de lucro (`brl(50_000)`) e não um estado vazio ou recalculado com outro recorte;
3. que a consulta ao servidor após a volta, se houver, usa o mesmo recorte (`query_bi01_operational_dataset` com `p_category: 'GPU'` e os meses `competenceKey`), sem nenhuma consulta com o recorte padrão;
4. que a volta retorna à origem: o foco ou a rolagem ficam no cartão de onde o ranking foi aberto (botão "Abrir ranking (Maior lucro total)" visível no viewport ou com foco), não no topo da página.

## O que fazer

Acrescente as quatro asserções logo após "Voltar ao Painel" em `verifyDashboard`. Elas valem para a passagem em 320 px. Use os helpers existentes (`bodyText`, `waitForCondition`, `cdp.eval` e `cdp.rpcCalls`). Leia os valores reais dos campos do recorte no DOM, como o teste já faz com `rankingCategory`. Para o item 4, confira primeiro em `src/` (grep por "Voltar ao Painel" e pela restauração de foco ou rolagem) o que o app promete. Afirme o comportamento implementado. Não invente um comportamento.

## Fora do escopo

Não mude código da aplicação. Se alguma asserção falhar por defeito real, por exemplo se a volta perder a competência ou voltar ao topo sem restaurar a origem, pare e relate o passo, o esperado e o obtido. O Opus decide a correção.

## Pronto quando

- `node --check` e `npx eslint` no script passam.
- O script BI-01 completo roda verde contra um Supabase local descartável, com stack próprio. Não reuse nem pare stacks de outros checkouts.
- Um commit `test(mvp-01): ...` com corpo descrevendo as asserções, os testes rodados e as limitações.
