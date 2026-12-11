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

O registro acompanha o commit documental inicial. A evidência de CA-47 é a confirmação da visibilidade privada, da referência remota `refs/heads/main` e do SHA do commit informado na entrega. A verificação pode ser repetida com `gh repo view Cassio06/hardware-manager --json url,visibility,defaultBranchRef`, `git ls-remote origin refs/heads/main` e `git status --short --branch`.

## Evidências de cada revisão futura

| Campo | Registro esperado |
|---|---|
| Identificação | Tarefa, branch, base, alvo, PR quando houver, data e revisor |
| Parecer | Aprovado, aprovado com observações, mudanças exigidas ou bloqueado |
| Achados | Severidade, arquivo/linha, comportamento, passos de reprodução seguros, impacto e correção esperada |
| Verificações | Critérios cobertos, ambiente, comandos, resultados e verificações pendentes com motivo |
| Publicação | SHA e branch confirmados, situação do push, limitações e encaminhamento |

P0 cobre risco crítico de segurança, corrupção, perda ou duplicação. P1 cobre regra obrigatória ou regressão relevante. P2 cobre melhoria com impacto não bloqueante justificado. Registre a correção no prompt de retorno e vincule o novo SHA quando houver reavaliação.
