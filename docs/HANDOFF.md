# Handoff

**Atualizado:** 12/12/2026 · Claude (Opus) coordena e revisa. Codex implementa pelo Orca em worktree próprio.

## Base

- Base integrada aceita: `feat/mig05-relatorio-previa` em `9607eba`. CI [49011880653](https://github.com/Cassio06/hardware-manager/actions/runs/49011880653) verde, com lint, typecheck, unitários, build, integração Supabase e E2E Chromium.
- `test/mvp01-conflito-sessao-expirada` em `bba6c00`: prova CA-17 de `version_conflict` e sessão expirada (401 simulado), com aviso de sessão expirada no login. Revisado e CI [49012787284](https://github.com/Cassio06/hardware-manager/actions/runs/49012787284) verde.
- `docs/handoff-claude` em `a5b8714` (sobre `bba6c00`): governança do Claude.
- `test/mvp01-recuperacao-preco` em `e3b8f90` (sobre `a5b8714`). Cenário 8 do CA-17: resposta perdida na alteração de preço, recuperada só por consulta, com 1 execução e 1 evento no banco e marcador em `sessionStorage` removido. Local: tsc, eslint, vitest src (1832) e build verdes. CA-17 completo verde 2× em Supabase descartável. CI [49014248998](https://github.com/Cassio06/hardware-manager/actions/runs/49014248998) verde em `cb0ae52`.
- `test/mvp01-ca46-retorno-painel` (sobre `343b05a`, CI 49015368939 verde): CA-46 em 320 px, a volta do ranking ao Painel preserva a competência, o lucro do recorte e a consulta ao servidor, e foca `#conteudo-principal`. O E2E BI-01 passou verde em Supabase descartável; tsc, eslint, vitest src (1832) e build verdes. CI [49018346532](https://github.com/Cassio06/hardware-manager/actions/runs/49018346532) verde em `71d194a`.
- `test/mvp01-jornada-compra-troca-venda` em `e3a23de` (sobre `1bcfef5`): novo E2E `verify-mvp01-jornada` (no CI após o CA-17), em 320 px e só pela interface. Compra de R$ 1.000 em M1 (mês anterior), triagem pela ficha técnica, troca 1:1 com volta de R$ 300 em D1, venda da recebida por R$ 900 em M2 (mês atual) e Painel M2 + GPU com ranking e volta (CA-46). Constantes independentes conferidas no banco: linhagem, custo 1.000 reconhecido uma vez (700 carregado), caixa por data efetiva (−1.000, +300 em D1, +900) e lucro de 200 só em M2, também no RPC e na tela. Verde em Supabase descartável; tsc, eslint, vitest src (1832) e build verdes. CI [49020714327](https://github.com/Cassio06/hardware-manager/actions/runs/49020714327) verde em `12c11b8`.
- `test/mvp01-renovacao-sessao` em `c9df821` (sobre `5d1045f`): novo E2E `verify-mvp01-sessao` (no CI após a jornada), em 390 px e com o build de produção. A renovação pelo refresh token real (gatilho: `expires_at` antecipado no `localStorage`, ticker do auth-js) faz 1 POST 200, rotaciona o token, revoga o anterior e mantém o app; a alteração de preço seguinte usa o novo token, com 1 execução. Com as sessões revogadas (admin signOut global), o refresh dá 400 e o app mostra o aviso de sessão expirada, limpa a tela e o storage e não grava. Verde 2× em Supabase descartável; tsc, eslint, vitest src (1832) e build verdes. CI [49023037176](https://github.com/Cassio06/hardware-manager/actions/runs/49023037176) verde em `db4a097`.
- `test/mvp02-restauracao-base-acumulada` (sobre `afe6175`): ensaios do MVP-02 reexecutados na base acumulada, com **Postgres 23/23** e **Auth 19/19**, contagens iguais às de `515542e` e limpeza sem sobras. Evidência em [MVP-02-ENSAIO-RESTAURACAO](tarefas/MVP-02-ENSAIO-RESTAURACAO.md).
- `ci/mvp02-restauracao-automatizada` em `88351c6` (sobre `92d17e7`): workflow `mvp02-restore-rehearsal.yml`, com disparo manual e push na própria branch com paths restritos, `contents: read`, sem segredos nem artefatos e limpeza só de recursos `hm-mvp02`. Runs 49024774074 (push) e 49025019104 (manual) verdes, com 23/23, 19/19 e LIMPEZA OK. Para repetir: `gh workflow run mvp02-restore-rehearsal.yml --ref <branch>`. O agendamento fica pendente da D-13.
- `feat/mvp02-exportacao-estoque-csv` em `9dbbf7f` (sobre `abef345`): exportação do estoque em CSV (RF-08 §3.8). Nova RPC somente leitura `export_company_inventory`, com os mesmos filtros e guardas da lista, leitura única e teto de 5.000 (`too_large` sem itens). Botão "Exportar CSV" no Estoque com a consulta aplicada; 19 colunas pt-BR, centavos exatos, zero ≠ ausente, custo atribuído, custos diretos e custo total (D-05) e proteção contra fórmulas. Verdes: tsc, eslint, vitest src (1860), build, integração 6/6 + est02 e E2E Chromium com download real, sem escrita. CI [49027431674](https://github.com/Cassio06/hardware-manager/actions/runs/49027431674) verde em `ac3a3dd`.
- `feat/mvp02-exportacao-transacoes-csv` em `a993bfc`: caixa efetivo e contas a pagar em CSV, em arquivos separados (RF-08). Local verde: tsc, eslint, vitest src (1900), build, integração e E2E. CI [49030558008](https://github.com/Cassio06/hardware-manager/actions/runs/49030558008) verde. Os bloqueios da revisão independente (download tardio e falta de contas a receber) foram corrigidos pelo Codex em `bba772b`, revisados e integrados na ponta.
- `feat/bi04-fechamento`: ponta atual, com as decisões de 12/12/2026 e a posição líquida (D-23) integradas (Codex `744f416`, revisado). Local verde: tsc, eslint, vitest src (1936), build, 38 integrações e E2E BI-01 e MIG-03. CI [49032936321](https://github.com/Cassio06/hardware-manager/actions/runs/49032936321) verde em `d50041b`, já com as correções das exportações.
- 21 de 25 marcos obrigatórios aceitos (F0-02 em 12/12/2026).

## Frente ativa: MVP-01

Cobertura E2E do CA-17 (`scripts/verify-mvp01-ca17-app-supabase-e2e.mjs`): reconsulta entre sessões, offline e reconexão, resposta segurada, conflito de versão e sessão expirada. CA-20 (venda em 320, 390 e 1280 px) está em `verify-neg02`. A recuperação após resposta perdida está provada em troca (`verify-neg03`, CA-10) e reserva (`verify-neg01`).

Última tarefa: [MVP-01-RENOVACAO-SESSAO](tarefas/MVP-01-RENOVACAO-SESSAO.md). Limites: a expiração é antecipada no cliente, e o JWT de 1 h não vence no servidor. No dev server, o StrictMode duplica o cliente Supabase (`useMemo` em `App.tsx:325`) e gera 2 refreshes; só em desenvolvimento. Antes: [MVP-01-JORNADA-COMPRA-TROCA-VENDA](tarefas/MVP-01-JORNADA-COMPRA-TROCA-VENDA.md), [MVP-01-CA46-RETORNO-PAINEL](tarefas/MVP-01-CA46-RETORNO-PAINEL.md) e [MVP-01-RECUPERACAO-PRECO](tarefas/MVP-01-RECUPERACAO-PRECO.md), entregue em `e3b8f90`. Limite do CA-46: o app foca o conteúdo principal ao voltar, mas não restaura a rolagem nem o cartão de origem. Avaliar com Cássio se isso deve virar requisito. Limites: a queda é simulada via CDP, o teste roda em Chromium headless, e o contrato citava `localStorage`, mas o app usa `sessionStorage`.

## Próximos passos

1. No Codex, pausadas pelo limite de uso e retomadas sozinhas pelo Orca: [BI-04-FECHAMENTO-2-HISTORICO](tarefas/BI-04-FECHAMENTO-2-HISTORICO.md) e [MVP-02-BACKUP-E-IMPLANTACAO](tarefas/MVP-02-BACKUP-E-IMPLANTACAO.md).
2. Depois: [MIG-02-CUSTO-AUSENTE](tarefas/MIG-02-CUSTO-AUSENTE.md) (bloqueia a MIG-05 se houver vendas sem custo), baixa dos saldos de abertura (sem ela, a posição líquida fica incompleta) e GAR-01 básico.
3. PR único para a `main` (D-20), deploy de teste, aceite físico e MIG-05 com Cássio.

## Depende de Cássio

- **BI-04:** D-11, D-17, D-18 e D-23 foram aprovadas em 12/12/2026 (ver `docs/DECISOES.md`), e o fechamento do Painel está liberado para implementação.
- **MIG-05:** conferência do acervo real, data de corte e saldos de abertura.
- **MVP-01:** aceite físico no Galaxy S25 Ultra, PC e notebook.
- **MVP-02:** a D-13 foi aprovada com custo zero (Free, backup próprio no R2 e RTO de 4 h). Falta a autorização de deploy e de conexão das contas na execução.
- **F0-02:** aceito em 12/12/2026. A D-20 foi aprovada: PR único para a `main` com CI verde, revisão do Claude e autorização de Cássio.
