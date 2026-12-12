# MVP-02 · Ensaio de backup e restauração do Postgres (CA-19, RNF-06)

Prova sintética da parte Postgres do CA-19: "Exportar dados e restaurar backup de teste. Valores, relações e quantidade de registros preservados". Segue o `GUIA_OPERACAO.md` ("Para o aceite de restauração, use ambiente separado, compare contagens, vínculos, amostras de resultados, acesso a arquivos e políticas por empresa"). Fica de fora: backup de objetos (arquivos privados), aceite físico e a decisão D-13 (retenção, periodicidade e objetivos de recuperação).

## Reexecução sobre a base acumulada afe6175 (12/12/2026)

Executado em `test/mvp02-restauracao-base-acumulada`, a partir de `afe6175` (ponta do MVP-01), com 47 migrations. Desde `515542e` entrou só a migration `1fa3c4c` (otimização da confirmação da abertura, sem tabela, coluna ou função nova). Windows com Docker Desktop e Supabase descartável próprio de cada script.

- **Postgres: 23/23.** 51 tabelas na origem e no destino; estrutura idêntica (coluna 922, função 164, gatilho 75, índice 244, política 49, relação 51, restrição 912); 13 tabelas com dados e digest de cada linha idêntico; 117 colunas de centavos; 198 FKs, sem órfãs; RLS de A e B igual à origem; 49 tabelas com RLS e isolamento A/B; saldos A 150000/35000/115000 e B 90000/12345/77655.
- **Auth: 19/19.** 2 usuários e 2 identidades com os mesmos UUIDs, sem senha, sessão nem token portados; senha errada recusada; login novo de A e B no destino com sessões novas; isolamento A/B via Auth e PostgREST; mesmos saldos via login.
- **Comparação com 515542e:** as mesmas contagens de tabelas, funções, centavos e FKs, sem regressão. Nenhuma correção foi necessária.
- **Limpeza:** os dois scripts relataram `LIMPEZA` OK; depois, `docker ps -a` e `docker volume ls` sem nenhum recurso `hm-mvp02`. As instâncias pré-existentes ficaram intactas.
- **Limites:** dados sintéticos pequenos (correção, não tempo nem volume); objetos privados (EST-04) fora do escopo atual, sem backup de arquivos ensaiado; RPO/RTO, retenção, hosting, HTTPS e orçamento dependem da D-13; mesma versão do Postgres (17.12) na origem e no destino; ensaio manual, não ligado ao CI.

## Reexecução sobre a versão 515542e

Os ensaios sintéticos passaram com **23/23 no Postgres e 19/19 no Auth**. O Postgres restaurou 51 tabelas, 164 funções, 117 colunas de centavos e 198 chaves estrangeiras sem órfãs. O conteúdo das 13 tabelas semeadas foi idêntico na origem e no destino. O Auth manteve os dois usuários e o isolamento entre empresas com novos logins no destino. Todos os recursos temporários foram encerrados.

As contagens nas seções abaixo referem-se à primeira execução documentada.

Executar: `node scripts/verify-mvp02-restore-rehearsal.mjs` (exige Docker; sem argumentos, sem variáveis de ambiente). Sai com 0 só se as 23 verificações passarem. Não está ligado a nenhum workflow.

## O que o script faz

1. **Cria os próprios recursos.** Origem: Supabase local descartável, projeto `hm-mvp02-<id>`, com `supabase/migrations` e portas livres (mesmo comando do CI, sem os serviços excluídos). Destino: outro servidor, um contêiner `hm-mvp02-dest-<id>` da mesma imagem do Postgres do Supabase, sem nenhum objeto do app.
2. **Semeia dados sintéticos** nas duas empresas pelas RPCs reais, no padrão dos `verify-*-e2e.mjs`: aquisição, triagem, venda com recebimento e despesas (uma parcialmente paga). A: 150000 de entrada, 35000 de saída. B: 90000 e 12345.
3. **Backup:** `pg_dump -Fc -n public -n internal`, executado dentro do contêiner de origem.
4. **Restauração:** `pg_restore --exit-on-error --single-transaction` dentro do contêiner de destino, como `supabase_admin` (o dump traz `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin`). Antes, o `public` vazio do destino é removido (o dump o recria) e os usuários sintéticos referenciados são inseridos em `auth.users`.
5. **Verifica** (tabela abaixo) e **encerra** só o que criou.

## Schemas e objetos

| Entra | Detalhe |
| --- | --- |
| `public` | 50 tabelas do app com dados, restrições (905 nos dois schemas), índices, gatilhos, 48 políticas RLS, funções, grants e `ALTER DEFAULT PRIVILEGES`. |
| `internal` | Tabelas, funções e gatilhos de apoio (`command_executions`, `company_sku_counters`, idempotência, travas). |
| `auth.users` | **Só `id` e `email`** dos usuários referenciados por `company_memberships.user_id`, para satisfazer a única FK do app para fora dos seus schemas. Senhas, identidades, sessões e tokens ficam fora. |

Não entram: `storage` e objetos privados (D-13), demais schemas gerenciados pela plataforma (`auth` além de `users`, `extensions`, `graphql*`, `realtime`, `vault`), papéis do cluster e suas senhas (já existem na imagem), extensões, `pg_dumpall`, WAL/PITR e backup físico. O destino reutiliza a plataforma da imagem; num restauro real o destino é um projeto Supabase novo, com os mesmos schemas gerenciados.

## Verificações e códigos

| Código | Prova |
| --- | --- |
| `RECUSA-NAO-EFEMERO` | A guarda `assertEphemeralPostgres` recusa 8 alvos inválidos, cada um com seu código: host remoto, porta padrão (54322 e 5432), porta que a execução não alocou, contêiner que não é o próprio (`supabase_db_hardware-manager`), contêiner inexistente ou sem o rótulo da execução. |
| `ORIGEM-EFEMERA`, `DESTINO-EFEMERO-VAZIO` | A guarda aprova origem e destino: loopback, porta alocada agora, contêiner com o rótulo `com.supabase.cli.project` ou `hm.mvp02.run` da execução e a porta publicada por ele. O destino começa sem tabelas do app. |
| `SEMEADURA` | Dados sintéticos criados pelas RPCs. |
| `BACKUP`, `RESTAURACAO` | Os dois comandos terminam sem erro (restauração em transação única). |
| `RELACOES-LISTA` | As 50 tabelas da origem existem no destino. |
| `ESTRUTURA` | Digest por categoria, igual nos dois: colunas (915), funções (146, corpo por `md5`), gatilhos (73), índices (243), políticas (48), relações com RLS/FORCE/dono/ACL, restrições (905), enums e domínios. |
| `CONTAGENS-E-CONTEUDO` | Contagem e `md5` do texto ordenado de todas as linhas, por tabela, idênticos (13 tabelas com dados). |
| `CENTAVOS-COLUNAS`, `CENTAVOS-CAIXA-ESPERADO` | Contagem e soma de todas as 117 colunas `*_cents` idênticas; `cash_entries.amount_cents` = 5 lançamentos e 287345, o valor semeado de forma independente. |
| `SEQUENCIAS` | Não há sequências no app; a comparação cobre se surgirem. |
| `RELACOES-FK`, `RESTRICOES-VALIDADAS` | 197 chaves estrangeiras (inclui `auth.users`) sem órfãs no destino, consultadas uma a uma, e nenhuma restrição `NOT VALID`. |
| `RLS-IGUAL-A/B-ORIGEM` | Como usuário `authenticated`, A e B veem no destino exatamente o que veem na origem, em cada tabela com RLS, no resumo FIN-01 e na recusa de ler a outra empresa. |
| `ISOLAMENTO-AB-DESTINO` | No destino, nenhuma tabela mostra linha da outra empresa, o total visível é só o próprio e a leitura do resumo da outra empresa é recusada. |
| `SALDO-A/B-FIN01` | `query_company_financial_overview` no destino devolve entradas/saídas/líquido 150000/35000/115000 (A) e 90000/12345/77655 (B). |
| `CONTROLE-NEGATIVO` | +1 centavo em `cash_entries` no destino (numa transação, desfeita) é acusado pelo digest e pela soma. |
| `LIMPEZA` | Nenhum contêiner nem volume com o id restante, e todos os contêineres que existiam antes continuam. |

## Segurança do ensaio

- Não lê `DATABASE_URL`, `SUPABASE_URL` nem chaves do ambiente. Credenciais da origem vêm de `supabase status` e da senha aleatória do destino, só em memória; a saída filtra linhas com chave, senha, token ou URL de conexão. A API de origem precisa usar a porta local reservada para o ensaio.
- O ensaio termina antes de escrever no destino caso encontre relações nos schemas do app.
- O dump fica num diretório temporário apagado no fim. Nada de dump, chave ou arquivo de ambiente entra no Git.
- Não toca serviços existentes e nunca usa `supabase stop --all`: encerra com `--project-id` próprio e remove o contêiner de destino pelo nome. Se algo sobrar, remove só os contêineres com o rótulo do projeto.

## Limites e observações

- Dados sintéticos pequenos (13 tabelas com linhas): prova correção, não tempo nem tamanho. RPO/RTO e o custo em volume real são da D-13.
- A comparação de restrições `CHECK` ignora parênteses: o `pg_restore` reescreve a árvore de `AND` (`((a AND b) AND c)` vira `(a AND b AND c)`), sem mudar o sentido. As demais restrições são comparadas literalmente.
- ACLs com valor padrão (`NULL`) e explícito do dono são tratadas como iguais (`acldefault`).
- No destino, `auth.uid()` da imagem só devolveu usuário com `request.jwt.claim.sub`; o verificador define as duas formas de contexto. Num ambiente real, confirmar essa leitura faz parte do aceite físico.
- Neste ensaio `auth.users` é restaurado só em `id` e `email`, só para a FK. O login no Auth do destino é provado no complemento abaixo; backup de senhas, sessões e demais dados do Auth continua fora.
- Origem e destino usam a mesma imagem e versão do Postgres (17.12); migrar entre versões diferentes não foi ensaiado.
- Rodou em Windows com Docker Desktop; as chamadas usam só `docker` e `npx supabase`, sem ferramentas Postgres no host.

## Complemento: login novo no Auth do destino (CA-19, identidade)

Executar: `node scripts/verify-mvp02-restore-auth-rehearsal.mjs` (exige Docker; sem argumentos nem variáveis de ambiente; reutiliza os helpers do script acima, que só ganhou `export`). Sai com 0 só se as 19 verificações passarem. Não está ligado a nenhum workflow.

**Ambiente.** Origem e destino são dois projetos Supabase locais descartáveis, `hm-mvp02-auth-o-<id>` e `hm-mvp02-auth-d-<id>`, com 16 portas alocadas pela execução. O destino tem Auth e PostgREST próprios e nenhuma migration do app. A guarda `assertEphemeralSupabase` exige, para cada lado: banco e API em loopback, portas alocadas agora e fora das portas conhecidas, contêineres do banco e do Kong com o rótulo do projeto publicando essas portas, e origem diferente de destino. Autoteste: 14 alvos inválidos recusados com código próprio e o válido aceito.

**O que é restaurado no destino.** O dump `public`+`internal` e, de `auth`, só as linhas de `auth.users` e `auth.identities` dos usuários referenciados por `company_memberships`, em colunas permitidas (13 de `users`: id, e-mail, aud, role, instância, confirmação, metadados e datas; 7 de `identities`). As colunas de token do GoTrue entram vazias. Ficam de fora senha/hash, `last_sign_in_at`, sessões, refresh tokens, MFA e tokens de uso único.

**O que o ensaio prova.**

| Código | Prova |
| --- | --- |
| `IDENTIDADE-IGUAL`, `MEMBERSHIPS-IGUAIS` | Mesmos UUIDs, e-mails, metadados e identidades (id, provider, provider_id, dados) nos dois Auth; empresas e memberships com o mesmo digest de linhas. |
| `SEM-SEGREDOS-PORTADOS` | Antes do login, o destino tem 0 senhas, 0 sessões, 0 refresh tokens, 0 fatores MFA e 0 tokens de uso único; a senha da origem e o refresh token da origem são recusados pelo Auth do destino. |
| `SENHA-ERRADA-RECUSADA` | Controle negativo: senha incorreta não entra. |
| `LOGIN-NOVO-DESTINO-A/B` | Senha nova, gerada na execução e definida pelo Auth do destino; `signInWithPassword` e `getUser` devolvem o mesmo UUID, e-mail e identidade da origem. |
| `SESSOES-NOVAS` | As sessões do destino nasceram no login novo e não coincidem com as da origem. |
| `ISOLAMENTO-AB-AUTH-POSTGREST` | Com o token do destino, pelo PostgREST: A e B veem só a própria empresa, o próprio membership e o próprio caixa; a outra empresa e o resumo financeiro dela são recusados; o acesso anônimo não vê nada; as leituras são iguais às da origem. |
| `SALDO-A/B-DESTINO` | `query_company_financial_overview` via login no destino: 150000/35000/115000 (A) e 90000/12345/77655 (B), iguais aos da origem. |
| `LIMPEZA` | Os dois projetos são encerrados pelo id; nenhum contêiner ou volume próprio sobra e os pré-existentes seguem intactos. |

**Segurança.** Senhas, chaves, tokens e dump existem só em memória e no diretório temporário da execução, apagado no fim; a saída filtra linhas com chave, senha, token ou URL de conexão. Só e-mails `@exemplo.invalid` e dados sintéticos. Nada toca instâncias existentes nem usa `supabase stop --all`.

**Limites.**
- Os projetos locais compartilham a chave de assinatura padrão de JWT do CLI; por isso o ensaio não usa "token da origem rejeitado no destino" como prova (seria aceito pela assinatura) e prova a não portabilidade pelo refresh token, pelas sessões e pela senha. A separação de chaves entre projetos é do ambiente gerenciado.
- A restauração das identidades é feita por SQL, com as colunas acima. Num projeto Supabase gerenciado, a forma de reinserir `auth.users`/`auth.identities` e de definir a senha nova (API de administração) precisa ser confirmada no aceite físico.
- Fora do escopo, como antes: Storage (o app não usa objetos), D-13 (retenção, periodicidade, RPO/RTO), hosting e aceite físico continuam pendentes.
- Provedores sociais, MFA e convites não existem no app; só a identidade de e-mail foi exercitada.
