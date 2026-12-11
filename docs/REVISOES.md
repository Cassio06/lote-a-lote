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

## Evidências de cada revisão futura

| Campo | Registro esperado |
|---|---|
| Identificação | Tarefa, branch, base, alvo, PR quando houver, data e revisor |
| Parecer | Aprovado, aprovado com observações, mudanças exigidas ou bloqueado |
| Achados | Severidade, arquivo/linha, comportamento, passos de reprodução seguros, impacto e correção esperada |
| Verificações | Critérios cobertos, ambiente, comandos, resultados e verificações pendentes com motivo |
| Publicação | SHA e branch confirmados, situação do push, limitações e encaminhamento |

P0 cobre risco crítico de segurança, corrupção, perda ou duplicação. P1 cobre regra obrigatória ou regressão relevante. P2 cobre melhoria com impacto não bloqueante justificado. Registre a correção no prompt de retorno e vincule o novo SHA quando houver reavaliação.
