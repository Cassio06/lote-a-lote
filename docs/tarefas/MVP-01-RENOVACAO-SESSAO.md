# MVP-01 · Renovação real de sessão e refresh token revogado

**Branch:** `test/mvp01-renovacao-sessao`, criada a partir de `test/mvp01-jornada-compra-troca-venda` (`5d1045f`).
**Critérios:** MVP-01 (sessão expirada e reconexão), CA-17 e CA-18 (nenhum dado de outra sessão ou empresa após a perda de acesso).

## Lacuna

A sessão expirada hoje é provada por uma resposta 401 simulada via CDP no CA-17. A renovação pelo refresh token real do Supabase Auth nunca foi exercitada no navegador. O app usa `persistSession: true` e `autoRefreshToken: true` (`src/lib/supabaseClient.ts`) e trata `TOKEN_REFRESHED` e `SIGNED_OUT` em `src/auth/supabaseAuthService.ts` (~261) e `src/auth/useAuth.ts` (~202–223). O `jwt_expiry` é 3600 s, com rotação de refresh token ativa (`supabase/config.jsonc` ~199–208). Não altere essa configuração, porque o CI compartilha o stack entre os scripts.

## Como forçar a renovação sem esperar uma hora

O Auth e o refresh token são reais. Só o gatilho do cliente é antecipado: no `localStorage`, reescreva o `expires_at` (e o `expires_in`, se houver) da sessão persistida (`sb-*-auth-token`) para um instante passado. O supabase-js então chama de verdade `POST /auth/v1/token?grant_type=refresh_token` no próximo ciclo de renovação ou uso. Descubra em `node_modules/@supabase/auth-js` o gatilho confiável: o ticker de renovação, `visibilitychange` ou um `getSession()` antes da requisição. Não falsifique tokens nem respostas.

## Cenários (novo script `scripts/verify-mvp01-sessao-app-supabase-e2e.mjs`, 390 px móvel)

1. **Renovação bem-sucedida:** entre pela tela de login com um usuário sintético e abra o Estoque com um item sintético. Antecipe a expiração e dispare a renovação. Afirme:
   - houve exatamente um POST real `grant_type=refresh_token` com resposta 200;
   - o novo `access_token` difere do anterior;
   - o refresh token rotacionou e o anterior ficou revogado em `auth.refresh_tokens`, conferido via `pg`;
   - a tela continua no app, sem a tela de login nem o aviso de sessão expirada.

   Em seguida, faça uma gravação pela interface (alterar o preço do item) e afirme que a requisição usou o novo token no `Authorization`. O banco deve ter exatamente uma execução do comando e o preço novo.
2. **Refresh token revogado:** revogue as sessões do usuário no servidor (admin `signOut` global com a service role, ou remoção em `auth.sessions` via `pg`) e antecipe a expiração. Afirme:
   - a renovação falha no servidor;
   - o app volta à tela de entrada com o aviso real de sessão expirada (`Sua sessão expirou. Entre novamente para continuar.`, de `src/App.tsx`);
   - os dados do Estoque saíram da tela e nenhuma gravação foi enviada;
   - ao entrar de novo, a lista volta.

   Se o app sair sem aviso, ou mantiver dados na tela, **pare e relate** como defeito (passo, esperado e obtido). Não corrija o app.
3. **Console:** só são descontados os erros de rede provocados no cenário 2, de forma estreita, como no CA-17.

## Entrega

- O novo script mais uma etapa em `.github/workflows/ci-supabase.yml`, logo após a da jornada MVP-01, com as mesmas variáveis.
- Não mude código da aplicação nem a configuração do Supabase.

## Pronto quando

- `node --check` e `npx eslint` no script passam.
- O script roda verde em Supabase local descartável, com stack próprio, e o stack é encerrado ao final.
- Um commit `test(mvp-01): ...` com corpo descrevendo o gatilho usado, as asserções, os testes rodados e as limitações (a expiração continua antecipada no cliente; o JWT de 1 h não chega a vencer no servidor).
