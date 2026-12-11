# Registro de revisão

## F0-01 · Revisão documental inicial · 11/12/2026

**Parecer — documentação preparada para validação de Cássio.** A arquitetura é tecnicamente viável para o escopo proposto, mediante os controles transacionais e de acesso descritos. A liberação de FND-01 depende do aceite do plano e das decisões de fundação.

| Escopo | Evidência |
|---|---|
| Requisitos | Leitura integral da versão 0.3.0 do documento mestre fornecido por Cássio |
| Destino | Conta `Cassio06` autenticada. Inventário dos repositórios acessíveis e consulta direta do nome provisório antes da criação |
| Viabilidade | Referências primárias de Supabase, PostgreSQL, Vite, Tailwind e requisitos de instalação PWA vinculadas à [arquitetura](ARQUITETURA.md) |
| Pontos de decisão | Competência, apropriação de despesas, trocas, recuperação em compras parceladas, devolução, comparabilidade e patrimônio registrados em [decisões](DECISOES.md) |
| Implementação | Fase documental. Os testes de aplicação e o aceite das planilhas reais pertencem às tarefas do backlog. |

O commit documental `273344c53398cf20b813fde04ddd7cb0dcf62fa1` foi confirmado em `refs/heads/main` no repositório privado. CA-47 foi verificado por metadados do GitHub, referência remota e comparação dos arquivos publicados com o commit local. A verificação pode ser repetida com `gh repo view Cassio06/hardware-manager --json url,visibility,defaultBranchRef`, `git ls-remote origin refs/heads/main` e `git status --short --branch`.

## FND-01 · Preparação da tarefa · 11/12/2026

Cássio autorizou o início da fundação e aceitou a direção visual. O Codex conferiu o repositório privado, definiu o escopo e encaminhou a tarefa ao Antigravity pelo terminal.

## FND-01 · Revisão técnica · 11/12/2026

**Parecer — aprovado com observação não bloqueante.** Revisão independente do Codex na branch `feat/fnd-01`. Base `462d0ff740320ab5202f69dfecc8470000451ae3`. Código revisado em `0e838481f3e3b2989263a621cb5ce4fba1f6f87b`, com autoria do Antigravity.

| Critério | Evidência |
|---|---|
| FND-01.1 · Ambiente reproduzível | Extração limpa do commit, `npm ci --no-fund` com sucesso e carregamento da aplicação pelo servidor local. |
| FND-01.2 · Validação automatizada | `npm run lint`, `npm run typecheck`, `npm test` e `npm run build` concluídos. Nove testes passaram em dois arquivos. |
| FND-01.3 · Interface responsiva | Conferência no navegador Orca em 320, 390 e 1280 px, com menus por largura, tema manual e persistência após recarregar. Foco visível verificado pelo teclado. O ajuste solicitado na revisão retirou identificadores internos, selos e o quadro de etapas futuras da tela inicial. |
| FND-01.4 · Integridade do Git | Diff comparado com a base, `git diff --check` aprovado, autoria preservada e varredura de padrões usuais de segredos sem ocorrências. |

**Observação P2.** Em `src/components/ThemeSelector.tsx:84`, o aviso de falha ao salvar diz que o tema voltará ao padrão do aparelho. Na reprodução com leitura disponível e `setItem` bloqueado, uma escolha anterior Escuro permaneceu salva. Após escolher Claro, a tela aplicou o novo tema durante a sessão e voltou para Escuro ao recarregar. Em uma futura revisão do componente, o Antigravity pode descrever a ocorrência como preferência atual temporária, sem afirmar qual tema será restaurado.

O Galaxy S25 Ultra e o notebook permanecem no aceite físico do MVP. A revisão aqui usou emulação de celular e navegador no PC. O resultado técnico é da branch de trabalho e aguarda autorização de integração.

## FND-02 · Revisão técnica · 11/12/2026

**Parecer — aprovado tecnicamente na branch de trabalho.** Revisão independente do Codex do SHA `422759ce891ab07098e06318ebe72016f6c510dc` em `feat/fnd-02`, com base `ce29df4d74ffb011a44df33ac0c504d45e03f11c`. O GitHub confirmou o mesmo SHA na branch publicada. A autoria de código, testes e migrations é do Antigravity.

| Critério | Evidência |
|---|---|
| FND-02.1 · Sessão | Login, restauração e encerramento de sessão e bloqueio sem vínculo. Testes locais cobrem descarte de resposta atrasada após logout. A interface fica fechada sem configuração de autenticação. |
| FND-02.2 · Recuperação | Cadastro público recusado. E-mail de recuperação recebido no Mailpit local, PKCE validado, senha redefinida e novo login comprovado. Testes cobrem rejeição de código inválido, reutilização de link, tentativa em outro navegador e remoção do código da URL ao concluir o evento de recuperação. |
| FND-02.3 · Isolamento | Duas empresas e uma conta sem vínculo exercitadas no Supabase real. RLS e grants verificados no PostgreSQL. Consulta cruzada retorna zero linhas. Escritas por visitantes e clientes autenticados sem privilégios administrativos foram recusadas. |
| FND-02.4 · Reprodutibilidade | O Codex repetiu `npm ci --no-fund`, lint, checagem de tipos, `npm test` e build em cópia limpa do SHA final. Todos passaram, com 19 testes locais. O CI passou as mesmas verificações, a inspeção do bundle e os 4 testes reais de integração. |

As primeiras tentativas de CI falharam na preparação das variáveis e, depois, na recuperação por reuso do mesmo verificador entre casos. O resultado válido é a [execução no SHA final](https://github.com/Cassio06/hardware-manager/actions/runs/48718096592), com as correções também revisadas no diff. A ocorrência do padrão de chave administrativa no teste de configuração é um valor fictício usado para testar rejeição.

A validação de autenticação real ocorreu no runner Linux, em ambiente descartável e com contas fictícias. A recuperação PKCE exige abrir o link no mesmo navegador em que foi pedida. O teste físico no S25 Ultra e no notebook fica para o aceite do MVP. A integração à `main` depende da autorização de Cássio.

### Complemento local após a ativação de SVM · 11/12/2026

O Windows reconheceu a virtualização ativa. Docker Engine 29.10.1 respondeu no contexto local `desktop-linux` com WSL 2, e o Supabase CLI 3.6.0 iniciou PostgreSQL, Auth, API e Mailpit no PC de Cássio.

- No SHA `422759ce891ab07098e06318ebe72016f6c510dc`, `npm run test:integration` passou novamente com 4 de 4 testes contra o Supabase local. A suíte cobre login, troca de senha, cadastro público fechado e isolamento entre as empresas fictícias.
- No navegador, o formulário com Supabase configurado abriu, rejeitou credenciais inválidas e manteve a área protegida fechada. Em largura de 390 px, a tela coube na viewport. O login com senha válida foi conferido pela suíte de integração.
- Após a rodada, o Supabase foi encerrado com preservação dos volumes locais e a prévia temporária foi fechada. O código e o parecer técnico da FND-02 permanecem vinculados ao SHA testado.

**Observação local não bloqueante.** O SDK emitiu um aviso sobre múltiplas instâncias do GoTrue com a mesma chave de armazenamento na prévia Vite. Nenhuma falha de login foi observada na suíte local. Na próxima revisão da autenticação, o Antigravity deve conferir a criação do cliente em `src/App.tsx` sob `StrictMode`, garantir uma instância por configuração ativa e verificar novamente login, restauração de sessão e recuperação.

## FND-03 · Revisão técnica · 11/12/2026

**Aprovada tecnicamente.** Base `422759ce891ab07098e06318ebe72016f6c510dc`. SHA do Antigravity `9830d5eb49df3834e20de3d4e790764a8707313e`, confirmado em `origin/feat/fnd-03`.

- O Codex revisou em conjunto as migrations, as regras por empresa e os testes de idempotência. Reexecutou somente os nove testes de contrato em `src/domain/contracts.test.ts`, todos aprovados.
- O [CI no SHA revisado](https://github.com/Cassio06/hardware-manager/actions/runs/48724322561) aprovou lint, tipos, build, 28 testes automatizados e 10 testes com Supabase real. As evidências cobrem instalação limpa, atualização da FND-02 com preservação dos vínculos, acesso por empresa, valores exatos e concorrência sem duplicação.
- A entrega estabelece o modelo de aquisição, unidades e histórico. A implementação do cadastro operacional começa após a validação do fluxo e da regra de alocação. Estornos e rateios em trocas seguem as decisões pendentes.

## Evidências de cada revisão futura

| Campo | Registro esperado |
|---|---|
| Identificação | Tarefa, branch, base, alvo, PR quando houver, data e revisor |
| Parecer | Aprovado, aprovado com observações, mudanças exigidas ou bloqueado |
| Achados | Severidade, arquivo/linha, comportamento, passos de reprodução seguros, impacto e correção esperada |
| Verificações | Critérios cobertos, ambiente, comandos, resultados e verificações pendentes com motivo |
| Publicação | SHA e branch confirmados, situação do push, limitações e encaminhamento |

P0 cobre risco crítico de segurança, corrupção, perda ou duplicação. P1 cobre regra obrigatória ou regressão relevante. P2 cobre melhoria com impacto não bloqueante justificado. Registre a correção no prompt de retorno e vincule o novo SHA quando houver reavaliação.
