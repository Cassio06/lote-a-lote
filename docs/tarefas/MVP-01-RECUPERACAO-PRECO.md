# MVP-01 · Recuperação de alteração de preço com resposta perdida

**Branch:** `test/mvp01-recuperacao-preco`, criada a partir de `docs/handoff-claude`.
**Critérios:** CA-17 (reconexão reconsulta o estado correto) e a regra de comandos idempotentes: se a resposta se perder, o app consulta o resultado antes de gravar de novo.

## Lacuna

O E2E `scripts/verify-mvp01-ca17-app-supabase-e2e.mjs` já prova reconsulta entre sessões, offline e reconexão, resposta segurada, `version_conflict` e sessão expirada. Ainda falta provar no navegador a recuperação de `change_inventory_item_listed_price` quando o servidor grava e a resposta se perde. O App já tem essa recuperação (`src/App.tsx`, em torno das linhas 776–845, `loadPendingPriceChangeMarker` e `checkPriceChange`). Hoje ela só tem prova unitária.

## O que fazer

Acrescente um cenário ao final do mesmo script, antes da limpeza, reaproveitando os helpers existentes. Use como modelo o fluxo CA-10 de `scripts/verify-neg03-app-supabase-e2e.mjs` (linhas ~800–860: `Fetch.enable` em `requestStage: 'Response'`, `Fetch.failRequest` com `ConnectionReset` e `Page.reload`).

1. Em uma sessão autenticada, abra um item sintético e altere o preço anunciado para um valor novo (ex.: R$ 2.610,00).
2. Intercepte a resposta de `*/rest/v1/rpc/change_inventory_item_listed_price*` e falhe somente o primeiro POST. O servidor grava e o navegador perde a resposta.
3. Afirme que a tela mostra o estado pendente ou incerto e não declara sucesso nem falha definitiva. Use os textos reais de `InventoryItemDetailView.tsx` ou `InventorySection.tsx`.
4. Afirme no banco (via `pg`) que o preço novo foi gravado **uma única vez**: uma linha em `command_executions` para o tipo do comando e um único evento ou registro de histórico de preço novo, conforme o schema real.
5. Recarregue a página. Afirme que o app recupera o resultado pela consulta `checkPriceChange` (contar as chamadas RPC com o contador CDP já existente). Afirme também que não houve segundo POST de `change_inventory_item_listed_price`, que a tela mostra o preço novo com a mensagem real de recuperação e que o marcador em `localStorage` foi removido.
6. Recarregue de novo e afirme que não há nova consulta de recuperação nem nova gravação.
7. Atualize o comentário de cabeçalho do script com o novo cenário.

## Fora do escopo

Não mude o código da aplicação. Se a prova revelar defeito real, pare e relate o passo, o esperado e o obtido. O Opus decide a correção. Não altere migrations, RPCs nem outros scripts.

## Pronto quando

- `node --check scripts/verify-mvp01-ca17-app-supabase-e2e.mjs` e `npx eslint scripts/verify-mvp01-ca17-app-supabase-e2e.mjs` passam.
- O script roda verde contra um Supabase local descartável (`npx supabase start`, com as variáveis `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` e `DATABASE_URL` tiradas de `npx supabase status`). Se não houver Docker disponível, registre isso. A prova então fica com o CI (`.github/workflows/ci-supabase.yml`).
- Um commit `test(mvp-01): ...` com corpo descrevendo o cenário, os testes rodados e as limitações.
