# Trabalho no Lote a Lote

Cássio define produto, prioridades e aceita entregas. Claude coordena: mantém uma frente por vez, escreve contratos e critérios de aceite em `docs/tarefas/`, revisa os diffs, publica as branches e acompanha o CI. O Codex implementa a maior parte das tarefas e revisa de forma independente o que o Claude escrever. Antigravity fica fora na fase atual. O detalhamento de papéis, modelos e esforço está no `CLAUDE.md`, que prevalece em caso de divergência.

- Codex, despachado pelo Orca, trabalha em worktree próprio a partir de um contrato fechado. Faz commit na própria branch e não faz push. Se o contrato depender de uma decisão de produto em aberto, para e relata.
- Claude revisa cada entrega antes da publicação. Mudanças de dados, dinheiro, RLS ou concorrência recebem revisão crítica.

Quando o limite de uso bloquear o Codex, Claude assume também a execução, com o subagente `executor`. Retome do checkpoint existente, confirme que a outra sessão deixou de editar o checkout e registre a autoria real. Código escrito pelo Claude recebe revisão independente do Codex quando ele voltar.

Comece pelo [handoff](docs/HANDOFF.md) e pela tarefa atribuída. Para trabalho paralelo, confirme base, contrato, arquivos de cada agente e ordem de integração. Cássio decide a integração à versão estável.

Use as descrições em `.agents/skills/` para selecionar somente as skills aplicáveis. Consulte apenas as referências necessárias para a tarefa. O [guia de skills](.agents/README.md) descreve a instalação e os gatilhos.

As decisões aprovadas e as restrições do projeto prevalecem sobre exemplos externos. Use dados sintéticos e ambientes autorizados. Mudanças de acesso, conexão a serviços remotos e deploy seguem as autorizações do projeto.
