# FND-02 · Login privado e isolamento por empresa

## Instruções para o Antigravity

Implemente a autenticação do Hardware Manager e a primeira fronteira de autorização por empresa. Cássio usará a mesma conta em três dispositivos. O acesso será provisionado de forma privada. A entrega será revisada pelo Codex com evidências de testes em Supabase real e descartável.

- **Repositório privado** [Cassio06/hardware-manager](https://github.com/Cassio06/hardware-manager)
- **Base da implementação** `ce29df4d74ffb011a44df33ac0c504d45e03f11c`, em `origin/feat/fnd-01`
- **Branch de implementação** `feat/fnd-02`. A branch `docs/fnd-02` contém o prompt e pode ser consultada com `git show origin/docs/fnd-02:docs/tarefas/FND-02.md`.

Antes de editar, confira o status, a branch, as instruções locais e a base. Se a branch de implementação já existir, preserve o trabalho e informe seu estado. Mantenha a direção visual aprovada e a preferência de tema de FND-01. Trabalhe em branch própria e preserve a autoria dos commits.

## Escopo

1. Integre o SDK oficial do Supabase ao cliente React. Use a URL e a chave pública do projeto como configuração. Mantenha chaves administrativas e credenciais de banco fora do cliente, do Git e dos logs. Sem configuração válida, mostre um estado claro de indisponibilidade, com o acesso fechado.
2. Entregue login por e-mail e senha, restauração e encerramento de sessão, recuperação de senha e redefinição pelo fluxo oficial do SDK. Deixe o cadastro público desabilitado tanto na interface quanto no serviço. Para pedidos de recuperação, dê a mesma confirmação independente da existência da conta. Valide redirecionamentos em destinos permitidos e evidencie o tratamento de links inválidos ou expirados. Use o envio local para testes. Documente o fluxo de provisionamento controlado e as limitações de recuperação entre navegadores. Nenhum usuário real deve ser criado nesta tarefa.
3. Proteja toda a tela de operação até a sessão e a associação com uma empresa serem confirmadas. Trate carregamento, erro, sessão expirada e usuário autenticado sem vínculo. Preserve a preferência de tema após recarregar ou sair. Ao encerrar sessão em um dispositivo, encerre a sessão local explicitamente.
4. Adicione migrations apenas para empresa e associação de acesso do proprietário. Ative RLS e use grants mínimos. Vincule o acesso à identidade autenticada e à associação armazenada no banco. O navegador só lê a empresa e o vínculo autorizados, enquanto o provisionamento fica no lado administrativo. Exercite as regras também pela API real. O isolamento deve sobreviver a requisições de visitante, conta sem associação e acesso a outra empresa de teste. Tabelas operacionais, Storage e regras financeiras ficam nos respectivos marcos.
5. Documente execução, provisionamento e testes com fixtures fictícias. No Windows atual, Docker, Podman e WSL não estão disponíveis. Rode a validação real em um runner Linux padrão do GitHub Actions, usando Supabase efêmero em containers. Restrinja a execução a verificações de branches e PRs, com permissões mínimas e sem projeto Supabase remoto, deploy, dados reais ou assinatura nova. Fixe a versão da CLI via dependência de desenvolvimento e lockfile. Controle a instalação e o tempo do job, preserve dados de acesso só no processo necessário e evite imprimir credenciais no log. Se o runner estiver indisponível, reporte os testes pendentes e a causa concreta. [Supabase local](https://supabase.com/docs/guides/local-development/cli/getting-started) · [Runners padrão](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).

Referências de implementação: [Auth por senha](https://supabase.com/docs/guides/auth/passwords) · [URLs de redirecionamento](https://supabase.com/docs/guides/auth/redirect-urls) · [Chaves do Supabase](https://supabase.com/docs/guides/getting-started/api-keys) · [Políticas de acesso a linhas](https://supabase.com/docs/guides/database/postgres/row-level-security).

## Aceite e verificação

| Critério | Evidência exigida |
|---|---|
| FND-02.1 · Login e estado da sessão | Login válido e inválido, recarga, saída e sessão ausente ou expirada. Usuário sem associação e ambiente sem configuração ficam bloqueados. Verificar tema, foco, teclado e celular. |
| FND-02.2 · Recuperação e provisionamento | Serviço recusa cadastro público. A conta de teste é provisionada administrativamente. Pedido de recuperação tem resposta neutra. Exercitar e-mail em servidor local de captura, redefinição válida, acesso com nova senha e rejeição de link inválido ou expirado. |
| FND-02.3 · Isolamento · CA-18, RNF-01 e RNF-02 | Banco real com duas empresas e contas de teste distintas. Cada conta lê apenas seu vínculo e sua empresa. Visitante e conta sem vínculo ficam bloqueados. Usuário comum não provisiona nem altera as associações pelo cliente. Evidenciar políticas e grants além do comportamento da interface. |
| FND-02.4 · Reprodutibilidade · RNF-03, RNF-09 e RNF-10 | `npm ci`, `npm run lint`, `npm run typecheck`, `npm test` e `npm run build` em cópia limpa. Registrar o job real de integração e suas verificações. Conferir configuração de exemplo e composição do bundle. |

## Devolutiva

Registre commits coerentes na branch de trabalho, com autoria real, motivo, testes executados e pendências. Devolva base e SHA, migrations, critérios atendidos, possíveis limitações e URL da execução real quando disponível. A branch pode ser publicada para rodar a integração do GitHub Actions. Preserve a `main` e as configurações de acesso. Use comparação contra `feat/fnd-01` para isolar o diff desta tarefa.

Consulte o [documento mestre](../../DOCUMENTO_MESTRE.md), a [arquitetura](../ARQUITETURA.md) e o [fluxo de revisão](../../CONTRIBUTING.md).
