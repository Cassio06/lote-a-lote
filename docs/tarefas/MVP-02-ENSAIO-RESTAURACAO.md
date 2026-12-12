# MVP-02 · Ensaio de backup e restauração do Postgres (CA-19, RNF-06)

Prova sintética da parte Postgres do CA-19: "Exportar dados e restaurar backup de teste. Valores, relações e quantidade de registros preservados". Segue o `GUIA_OPERACAO.md` ("Para o aceite de restauração, use ambiente separado, compare contagens, vínculos, amostras de resultados, acesso a arquivos e políticas por empresa"). Fica de fora: backup de objetos (arquivos privados), aceite físico e a decisão D-13 (retenção, periodicidade e objetivos de recuperação).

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
| `public` | 49 tabelas do app com dados, restrições (891 nos dois schemas), índices, gatilhos, 47 políticas RLS, funções, grants e `ALTER DEFAULT PRIVILEGES`. |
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
| `RELACOES-LISTA` | As 49 tabelas da origem existem no destino. |
| `ESTRUTURA` | Digest por categoria, igual nos dois: colunas (904), funções (144, corpo por `md5`), gatilhos (71), índices (240), políticas (47), relações com RLS/FORCE/dono/ACL, restrições (891), enums e domínios. |
| `CONTAGENS-E-CONTEUDO` | Contagem e `md5` do texto ordenado de todas as linhas, por tabela, idênticos (13 tabelas com dados). |
| `CENTAVOS-COLUNAS`, `CENTAVOS-CAIXA-ESPERADO` | Contagem e soma de todas as 115 colunas `*_cents` idênticas; `cash_entries.amount_cents` = 5 lançamentos e 287345, o valor semeado de forma independente. |
| `SEQUENCIAS` | Não há sequências no app; a comparação cobre se surgirem. |
| `RELACOES-FK`, `RESTRICOES-VALIDADAS` | 195 chaves estrangeiras (inclui `auth.users`) sem órfãs no destino, consultadas uma a uma, e nenhuma restrição `NOT VALID`. |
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
- `auth.users` é restaurado só em `id` e `email`: o Auth (contas, senhas, sessões) precisa do seu próprio backup e fica fora deste ensaio.
- Origem e destino usam a mesma imagem e versão do Postgres (17.12); migrar entre versões diferentes não foi ensaiado.
- Rodou em Windows com Docker Desktop; as chamadas usam só `docker` e `npx supabase`, sem ferramentas Postgres no host.
