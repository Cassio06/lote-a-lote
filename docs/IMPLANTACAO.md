# Implantação e recuperação do Hardware Manager

A D-13 prevê Cloudflare Pages, Supabase Free em São Paulo e cópias diárias criptografadas no R2. A meta é perder no máximo 24 horas de alterações (RPO) e retomar em até 4 horas (RTO). Execute a implantação e conecte as contas após autorização de Cássio. Faça a primeira passagem com dados sintéticos.

## Implantação

Use o Git Bash no Windows para os blocos de terminal deste guia. Abra a pasta do repositório e carregue as variáveis privadas a partir do cofre em uma sessão reservada.

1. **Supabase.** No painel, crie um projeto **Free** em **South America (São Paulo)**. Guarde a senha do banco e o identificador do projeto no cofre de Cássio. Em **Connect**, confira que existe a opção **Session pooler** e confirme com o responsável técnico que o banco é Postgres 17. Reserve o segundo projeto Free para o ensaio ou para recuperação. Se escolher a região errada, refaça o projeto enquanto estiver vazio.
2. **Migrations.** Abra um terminal na pasta do repositório, no commit aprovado. Com Node 24 e a CLI autenticada na conta autorizada, rode os comandos abaixo. Use `SUPABASE_PROJECT_REF` para identificar o projeto e `SUPABASE_DB_PASSWORD` para fornecer a senha à CLI. Confira a referência antes de confirmar e veja se a lista final mostra as mesmas versões no repositório e no servidor. Se falhar em um projeto ainda vazio, corrija a causa e repita em um projeto novo. Em projeto com dados, preserve o original e siga o roteiro de recuperação.

   ```bash
   npm ci
   npx supabase link --project-ref "$SUPABASE_PROJECT_REF"
   npx supabase db push --remote
   npx supabase migration list --remote
   ```

3. **Auth e URLs.** Escolha o nome do futuro projeto no Pages. Em **Authentication → URL Configuration**, informe a URL HTTPS da produção no campo **Site URL** e autorize a URL exata de recuperação, terminada em `/redefinir-senha`. Confira a origem prevista e o caminho. Para testar recuperação numa prévia autorizada, adicione somente a URL exata dessa prévia ao projeto sintético e retire-a após o teste. Para reverter uma alteração de URL, restaure a origem anterior e remova a entrada nova. [Configuração oficial de URLs do Supabase](https://supabase.com/docs/guides/auth/redirect-urls)
4. **Cadastro público desligado.** Em **Authentication → Sign In / Providers**, mantenha e-mail e senha, desative **Allow new users to sign up** e **Allow anonymous sign-ins**. Confira no painel que ambos estão desligados. Se mudar a configuração por engano, desligue novamente e revise os usuários que apareceram no intervalo. [Configuração oficial do Auth](https://supabase.com/docs/guides/auth/general-configuration)
5. **Proprietário.** No **SQL Editor**, o responsável técnico aplica os grants abaixo após as migrations. Projetos novos exigem grants explícitos na Data API. Esses grants atendem às duas tabelas usadas pelo script administrativo, inclusive à reversão se o provisionamento falhar. Abra um terminal privado. Carregue do cofre `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PROVISION_EMAIL`, `PROVISION_PASSWORD`, `PROVISION_COMPANY_NAME` e, se necessário, `PROVISION_TIMEZONE`. Rode `node scripts/provision-owner.mjs` uma vez. Confirme o usuário no painel Auth e o vínculo `owner` ativo para a empresa correta. Feche o terminal ao terminar. Em um projeto sintético sem uso, reprovisione num projeto novo se precisar desfazer. Para uma empresa em uso, corrija o vínculo com o responsável técnico e preserve os registros da empresa. O SMTP padrão atende somente endereços autorizados da equipe e tem limite de dois envios por hora, sem garantia de entrega. Teste a recuperação com o próprio endereço do proprietário antes do aceite. [Grants da Data API](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically) · [Limites de e-mail do Auth](https://supabase.com/docs/guides/auth/auth-smtp)

   ```sql
   grant select, insert, delete on public.companies to service_role;
   grant select, insert on public.company_memberships to service_role;
   ```

6. **Pages.** Em **Workers & Pages**, crie um projeto Pages conectado ao repositório autorizado. Escolha `main` como branch de produção, use `npm run build`, saída `dist` e Node 24 (`NODE_VERSION`). Configure `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY` com a URL do projeto e a chave pública do Supabase. Crie prévias com um projeto sintético separado. Confira que a origem publicada coincide com o Site URL, que login e Estoque funcionam, que `/redefinir-senha` abre e que o Console do navegador está livre de violações CSP. Para reverter a versão do site, abra **Deployments** e volte à última publicação válida. [Configuração de build do Pages](https://developers.cloudflare.com/pages/configuration/build-configuration/)
7. **R2 e chave.** Confira as cotas abaixo antes de ativar a assinatura R2. Crie um bucket dedicado privado na classe **Standard**, com acesso público desativado. Em **Manage R2 API tokens**, gere acesso **Object Read & Write** limitado a esse bucket. Guarde as credenciais no cofre. No computador de Cássio, instale age 1.4 e use `age-keygen -pq=false -o` com o caminho privado escolhido. Essa opção gera o par X25519 compatível com o cliente do runner. Guarde a chave privada fora do repositório, em cofre criptografado sob controle de Cássio, com uma segunda cópia offline protegida. Confira a chave pública com `age-keygen -y` usando o arquivo privado. Em caso de rotação, mantenha as chaves antigas até expirar a última cópia que dependa delas. Para interromper os envios, desative o workflow e revogue o token. Preserve o bucket e as chaves enquanto as cópias estiverem em retenção. [Configuração de acesso R2 pela API S3](https://developers.cloudflare.com/r2/get-started/cli/)
8. **Segredos do GitHub.** Na página do repositório, em **Settings → Secrets and variables → Actions**, cadastre os nomes abaixo. O runner IPv4 usa o **Session pooler** na porta 5432. Copie a URI de **Connect → Session pooler** e preencha a senha com codificação de URL para caracteres especiais. Em **Database Settings → SSL Configuration**, baixe o certificado CA do banco e copie o conteúdo PEM completo em `BACKUP_DB_CA_PEM`. Habilite **Enforce SSL on incoming connections** no projeto ainda em preparação. O Supabase documenta `pg_dump` pelo pooler em modo sessão, que mantém a sessão PostgreSQL durante o dump. O fluxo usa `pg_dump` 17, valida a versão do servidor e exige TLS com verificação de nome e certificado nas conexões remotas. Para suspender de imediato, desative o workflow e remova seus segredos. [Compatibilidade do pooler com `pg_dump`](https://supabase.com/kb/troubleshooting/pg_dump-fails-with-query-would-be-affected-by-row-level-security-policy-1d5783) · [Conexão com o certificado do Supabase](https://supabase.com/docs/guides/database/psql)

   | Nome | Origem |
   | --- | --- |
   | `BACKUP_DB_URL` | URI do Session pooler do Supabase |
   | `BACKUP_DB_CA_PEM` | Conteúdo do certificado CA baixado no painel do Supabase |
   | `BACKUP_AGE_RECIPIENT` | Chave pública age gerada no computador de Cássio |
   | `BACKUP_S3_ENDPOINT` | Endpoint de conta para a API S3, em HTTPS |
   | `BACKUP_S3_BUCKET` | Nome do bucket dedicado |
   | `BACKUP_S3_KEY_ID` | ID da chave de acesso R2 |
   | `BACKUP_S3_SECRET_KEY` | Segredo da chave de acesso R2 |

9. **Primeira cópia.** Em **Actions → Backup diário criptografado**, escolha **Run workflow** na branch de produção aprovada. Confira a mensagem de envio e verificação por download e veja um objeto datado sob `hardware-manager/backup-diario/` no R2. O GitHub executa o agendamento diário às 06h23 UTC quando o workflow está na branch padrão `main`. Com todos os segredos vazios, a execução termina com aviso. Se só parte deles estiver preenchida, a execução falha e mostra os nomes que faltam. Nos dois casos, a checagem encerra antes de acessar o Supabase ou o R2. Após um envio verificado, o script só remove objetos de cópia com mais de 30 dias no prefixo próprio e preserva a cópia recém-verificada. Deixe o script cuidar da retenção do prefixo. [Agendamento no GitHub Actions](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule)
10. **Teste de restauração.** Execute o roteiro abaixo em um projeto novo com a primeira cópia sintética e registre duração, login, consultas e resultado. Confirme que o original continua disponível. Encerre o projeto de ensaio após conferir a referência, preservando o original e o objeto R2. Repita o ensaio após mudanças importantes de Postgres ou Auth e periodicamente para medir o RTO.

## Recuperação em até quatro horas

| Janela | Ação e conferência |
| --- | --- |
| Até 30 min | Interrompa novas escritas e pause o workflow. Confirme o horário da falha, verifique se o Supabase apenas pausou e tente reativá-lo pelo painel. Se precisar restaurar, selecione no R2 a cópia verificada mais recente, anterior ao incidente. Anote o horário UTC do nome para estimar o intervalo a reconciliar. |
| Até 90 min | Abra um destino Free novo em São Paulo, com Postgres 17. Mantenha-o vazio, inclusive de migrations, usuários e arquivos. Configure as URLs e o cadastro fechado. No computador de recuperação, instale Node, os clientes PostgreSQL 17 (`pg_restore` e `psql`), AWS CLI, `age` e `tar`. Separe espaço local privado para o pacote e os arquivos extraídos. Use `npm ci` no repositório aprovado. |
| Até 150 min | Carregue `RESTORE_DB_URL` com o Session pooler **do destino**, `RESTORE_DB_CA_PEM` com o conteúdo do certificado CA e `RESTORE_AGE_IDENTITY_FILE` com o caminho da chave privada. Carregue as quatro variáveis `BACKUP_S3_*` de acesso ao R2. Pode usar um token temporário só de leitura para a recuperação. Confirme visualmente o destino e use o nome completo do objeto em `RESTORE_OBJECT_KEY`. Rode o comando abaixo. O script confere a criptografia, SHA-256 e tamanho, recusa um destino ocupado e grava identidades, dados, estruturas e histórico numa transação. Confirme a mensagem de conclusão. Em caso de falha, confira o destino e a chave antes de repetir. |
| Até 210 min | Redefina a senha do proprietário pelo Auth do destino, preservando o UUID existente. Use a recuperação por e-mail se o SMTP estiver disponível. O procedimento administrativo descrito abaixo atende quando o e-mail falha. Teste login, vínculo, Estoque, Caixa e Painel em uma prévia autorizada, com as variáveis públicas apontando ao destino. Compare os dados até o horário da cópia com os registros de referência e revise transações posteriores para reconciliação. |
| Até 240 min | Com o aceite de Cássio, aponte a produção do Pages ao destino, publique o build e confira login e leituras no endereço definitivo. Atualize `BACKUP_DB_URL` e `BACKUP_DB_CA_PEM`, rode uma cópia manual verificada e reative o agendamento. Preserve o projeto anterior e a cópia usada. Se a troca falhar e o projeto anterior estiver íntegro, restaure as variáveis de produção e volte à última publicação válida antes de reabrir as escritas. |

```bash
node scripts/backup/restore.mjs "$RESTORE_OBJECT_KEY"
```

Para redefinir a senha administrativamente, copie `RESTORE_OWNER_ID` do usuário existente em **Authentication → Users** no destino. Carregue `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` **do destino** e uma senha temporária em `PROVISION_PASSWORD`. Use um terminal privado, compartilhe a senha pelo cofre e troque-a após a entrada. O comando edita a conta existente e preserva seu vínculo com a empresa.

```bash
node --input-type=module <<'JS'
import { createClient } from '@supabase/supabase-js'
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESTORE_OWNER_ID, PROVISION_PASSWORD } = process.env
if (![SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESTORE_OWNER_ID, PROVISION_PASSWORD].every(Boolean)) process.exit(1)
const client = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const { error } = await client.auth.admin.updateUserById(RESTORE_OWNER_ID, { password: PROVISION_PASSWORD })
if (error) process.exit(1)
console.log('Senha redefinida no Auth do destino.')
JS
```

A cópia inclui os schemas `public` e `internal`, o histórico de migrations e as identidades dos usuários vinculados às empresas. Senhas, sessões, tokens do Auth, arquivos do Storage e configuração dos serviços ficam fora da cópia. O manifesto criptografado registra tamanhos, SHA-256, versão do banco, versão das migrations e contagens por tabela. O horário da cópia e as mensagens de confirmação do Actions servem para acompanhar o RPO. Se a execução atrasar, falhar ou avisar que todos os segredos estão vazios, corrija a causa e rode uma cópia manual. Na falha por configuração parcial, use os nomes exibidos para localizar os segredos ausentes. Se o banco exceder 350 MB (70% de 500 MB), a execução conclui a cópia e mostra o alerta de capacidade como falha no Actions.

## Cotas do plano gratuito

Documentação oficial consultada em **12/12/2026**. O custo zero depende do uso agregado das contas e do tamanho das cópias.

| Serviço | Limite que afeta o plano |
| --- | --- |
| Supabase Free | Até dois projetos ativos, 500 MB de banco por projeto, 5 GB de egress sem cache e 50 mil usuários ativos mensais. A saída pelo pooler conta na cota compartilhada com o app. Projetos de baixa atividade podem pausar após uma semana. A cópia própria atende à recuperação do plano. [Preço e cotas](https://supabase.com/pricing) · [Egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress) |
| Pages Free | 500 builds/mês, um por vez, com até 20 min por build, 20 mil arquivos por site e 25 MiB por arquivo. Prévias consomem a cota de builds. [Limites](https://developers.cloudflare.com/pages/platform/limits/) |
| R2 Standard | 10 GB-mês, 1 milhão de operações classe A e 10 milhões de classe B por mês, com saída gratuita. A assinatura é por uso e cobra excedentes. Com cerca de 31 cópias presentes no pico, uma média de 300 MB por objeto já se aproxima do limite de armazenamento. Considere outros buckets, reexecuções e o intervalo entre verificações bem-sucedidas. Confira o consumo no painel antes de ativar e após a primeira cópia. [Preços](https://developers.cloudflare.com/r2/pricing/) · [Ativação](https://developers.cloudflare.com/r2/get-started/) |
| GitHub Actions privado no Free | US$ 12/mês de computação incluída, equivalentes a 2.000 min no Linux padrão a US$ 0,006/min. Até 620 min para 31 execuções diárias no limite de 20 min, além de CI e disparos manuais. Confira o saldo do proprietário e habilite a interrupção de uso no orçamento de excedentes. [Computação incluída](https://docs.github.com/en/billing/reference/product-usage-included) · [Tarifas](https://docs.github.com/en/billing/reference/actions-runner-pricing) · [Orçamentos](https://docs.github.com/en/billing/concepts/budgets-and-alerts) |

Se a projeção de egress do Supabase, armazenamento do R2 ou minutos compartilhados do GitHub passar da cota, o custo zero e a política de cópia deixam de caber simultaneamente no plano. Leve a projeção a Cássio antes de ativar ou manter a execução com cobrança. A cota do R2 pode acabar antes do alerta de tamanho do Postgres, pois o alerta observa o banco e o R2 mede as cópias armazenadas ao longo do mês.

## Ensaio local reproduzível

Na raiz do repositório, com as dependências instaladas, prepare no `PATH` os clientes PostgreSQL 17, `age` e `age-keygen` 1.4, `tar`, AWS CLI e o executável `moto_server` (pacote Python `moto[server]`). Use Docker local e disponibilize o arquivo da CLI de Wrangler em `MVP02_WRANGLER_BIN` e a entrada ESM do Playwright em `MVP02_PLAYWRIGHT_MODULE`. Se precisar selecionar o navegador instalado, defina `CHROME_BIN`. Rode `node scripts/backup/verify-local.mjs`. O ensaio cria dois projetos Supabase e um endpoint S3 próprios, sem contas remotas. O Pages roda localmente pelo Wrangler. O Chromium usa o host HTTPS permitido pela CSP e encaminha as chamadas de Auth e Estoque à API sintética.
