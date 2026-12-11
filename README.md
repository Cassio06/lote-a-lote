# Hardware Manager

Gestão da revenda de hardware, da compra de um PC, kit ou lote à saída de cada peça e à apuração do resultado da operação.

**Status — fundação local revisada.** FND-01 foi implementada e aprovada tecnicamente na branch de trabalho. A direção visual segue o esboço confirmado por Cássio. O documento mestre v0.3.1 e as decisões pendentes continuam como referência.

## Escopo do MVP

| Área | Entrega prevista |
|---|---|
| Aquisições e estoque | Origem de cada unidade, alocação de custos, avarias, manutenção, testes, preços e alertas |
| Negociações e financeiro | Reservas e sinais, vendas à vista e a prazo, trocas encadeadas, recebíveis, caixa e reversões auditáveis |
| Inteligência comercial | Lucro mensal, recordes, faturamento, margens, ROI, giro, rankings de produtos e lotes, recuperação de capital e evolução patrimonial |
| Migração e exportação | Importação seletiva de XLSX e CSV, histórico mensal, posição inicial conciliada, fotografias patrimoniais opcionais e exportação |
| Experiência e acesso | Interface em português para PC e celular, sessão privada, sincronização e detalhamento dos cálculos |

Garantias básicas e fotos privadas têm prioridade pendente de validação. A entrega inicial tem foco gerencial. O documento mestre define os limites do MVP e as evoluções posteriores.

## Documentação

| Documento | Conteúdo |
|---|---|
| [Documento mestre](DOCUMENTO_MESTRE.md) | Requisitos oficiais, critérios de aceitação e decisões pendentes |
| [Arquitetura proposta](docs/ARQUITETURA.md) | Viabilidade, desenho relacional, invariantes e riscos |
| [Modelagem do banco (FND-03)](docs/MODELAGEM_BANCO.md) | Schema fundacional, integridade composta, RLS, idempotência, precisão monetária/legado e decisões em aberto |
| [Decisões](docs/DECISOES.md) | Propostas para aprovação, responsáveis e momento da decisão |
| [Backlog](docs/BACKLOG.md) | Tarefas, dependências, aceites e evidências esperadas |
| [Quadro de trabalho](docs/ESTADO_ATUAL.md#quadro-de-trabalho) · [Gestão das entregas](docs/GESTAO_ENTREGAS.md) | Estado das frentes, fluxo Kanban e marcos de produto |
| [Revisões](docs/REVISOES.md) | Pareceres, verificações e checkpoints |
| [Guia de operação](docs/GUIA_OPERACAO.md) | Preparação da migração, conciliação, uso e recuperação |
| [Contribuição](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) | Fluxo de trabalho, revisão e histórico por marco |

## Roadmap

1. Aprovar as decisões de arquitetura e do núcleo financeiro.
2. Montar ambiente local reproduzível, autenticação privada e fundação responsiva.
3. Entregar aquisições, estoque, inspeções e manutenção.
4. Entregar reservas, vendas, trocas, recebimentos, despesas e reversões.
5. Entregar relatórios, alertas e migração de dados com reconciliação.
6. Validar o fluxo integrado, sincronização PC/celular e restauração em ambiente separado.

Cássio define o produto e autoriza a integração. O Codex define arquitetura e contratos e verifica as entregas de forma independente. Antigravity lidera backend e integração. Claude Code lidera frontend e experiência de uso. Acompanhe os checkpoints e responsáveis no [estado atual](docs/ESTADO_ATUAL.md).

## Execução local em Windows

A fundação web roda localmente com React, TypeScript (modo estrito), Vite e Tailwind CSS, sem conta externa, chaves privadas ou dados reais.

### Pré-requisitos e versões verificadas

- **Node.js**: `^22.13.0 || ^24.0.0 || >=26.0.0` (recomendado usar uma linha LTS suportada ou a versão verificada neste ambiente: **Node.js `26.13.1`**)
- **npm**: `>=10.0.0` (verificado com **npm `11.20.0`**)
- **Sistema verificado**: Windows com PowerShell

### Configuração opcional de ambiente

Sem configuração válida do Supabase, a interface permanece fechada em estado claro de indisponibilidade, mantendo apenas o controle de tema funcional. Para conectar a uma instância local descartável, copie [`.env.example`](.env.example) para `.env`:

```powershell
Copy-Item .env.example .env
```

Variáveis efetivamente lidas pela interface (todas públicas):

| Variável | Padrão | Finalidade |
|---|---|---|
| `VITE_APP_NAME` | `Hardware Manager` | Nome exibido na barra lateral, cabeçalho e título principal |
| `VITE_SUPABASE_URL` | *(sem padrão)* | URL pública da API do Supabase (ex.: `http://127.0.0.1:54321`) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | *(sem padrão)* | Chave pública (`publishable` ou `anon`) do Supabase |

> Nunca armazene chaves administrativas (`service_role` / `sb_secret_`), credenciais de banco ou dados reais em variáveis `VITE_*` nem em arquivos rastreados pelo Git. O cliente também bloqueia chaves privilegiadas caso sejam informadas por engano.

### Instalar, executar, verificar e compilar

No PowerShell, na raiz do repositório:

```powershell
# 1. Instalar dependências de forma reproduzível a partir do package-lock.json
npm ci

# 2. Iniciar o servidor local de desenvolvimento
npm run dev
```

Por padrão, o Vite abre a aplicação em `http://localhost:5173`.

Comandos de verificação e compilação (executam localmente sem Docker, sem credenciais e em modo não interativo):

```powershell
# Análise estática (ESLint)
npm run lint

# Checagem estrita de tipos (TypeScript)
npm run typecheck

# Testes unitários e de comportamento da interface (Vitest + Testing Library)
npm test

# Compilação de produção (saída em dist/)
npm run build

# Pré-visualização local da compilação gerada em dist/
npm run preview
```

### Autenticação privada, provisionamento e testes com Supabase real

- **Cadastro público desabilitado:** tanto a interface quanto `supabase/config.jsonc` (`enable_signup = false`) bloqueiam criação de contas pelo navegador.
- **Provisionamento controlado (administrativo):** novas empresas e vínculos de proprietário são criados fora do navegador com [scripts/provision-owner.mjs](scripts/provision-owner.mjs), usando apenas variáveis de servidor (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PROVISION_EMAIL`, `PROVISION_PASSWORD`, `PROVISION_COMPANY_NAME`). Nenhum dado real deve ser usado em testes.
- **Isolamento no banco (RLS e grants mínimos):** a migration [20261211000100_fnd02_companies_and_memberships.sql](supabase/migrations/20261211000100_fnd02_companies_and_memberships.sql) ativa `ENABLE` e `FORCE ROW LEVEL SECURITY` em `public.companies` e `public.company_memberships`, revoga privilégios de `public`/`anon`/`authenticated` e concede apenas `SELECT` restrito à identidade autenticada (`auth.uid()`) com vínculo ativo.
- **Modelagem fundacional (FND-03):** as migrations aditivas [20261211000200_fnd03_acquisitions_inventory_and_events.sql](supabase/migrations/20261211000200_fnd03_acquisitions_inventory_and_events.sql) e [20261211000300_fnd03_internal_command_idempotency.sql](supabase/migrations/20261211000300_fnd03_internal_command_idempotency.sql) criam `public.acquisitions`, `public.inventory_items`, `public.inventory_item_events` e o schema interno `internal` (fora da API pública PostgREST) para idempotência e concorrência transacional. Detalhes completos em [docs/MODELAGEM_BANCO.md](docs/MODELAGEM_BANCO.md).
- **Recuperação de senha e limitação entre navegadores (PKCE):** o fluxo oficial utiliza PKCE (`flowType: 'pkce'`) com redirecionamento restrito a `/redefinir-senha` na origem atual e resposta neutra independente da existência da conta. Por segurança do PKCE, o link enviado por e-mail deve ser aberto **no mesmo navegador** em que a solicitação foi feita; abrir em outro navegador ou reutilizar um link já consumido/expirado é rejeitado com instrução para solicitar novo envio.
- **Saída local por dispositivo:** clicar em `Sair` executa `signOut({ scope: 'local' })`, encerrando apenas a sessão do dispositivo atual e preservando a preferência visual de tema.
- **Integração real em ambiente efêmero (GitHub Actions / Linux com Docker):** no Windows atual sem Docker/WSL, a suíte real (`npm run test:integration`) é executada automaticamente em runner Linux padrão pelo workflow [.github/workflows/ci-supabase.yml](.github/workflows/ci-supabase.yml) com a CLI `supabase` fixada em `devDependencies` (`3.6.0`), containers descartáveis (Postgres, GoTrue, PostgREST e Mailpit local para captura de e-mails), sem projeto remoto, sem deploy e sem imprimir credenciais nos logs.

### Preferências locais

A aplicação grava no `localStorage` a preferência visual de tema (`Sistema`, `Claro` ou `Escuro`, chave `hm.themePreference`), preservada ao recarregar ou sair da conta. Se o armazenamento local estiver bloqueado ou indisponível, o tema continua utilizável durante a sessão e exibe um aviso de atenção. A sessão autenticada segue a persistência do SDK oficial do Supabase e é encerrada localmente ao sair.
