# Handoff

**Atualizado em 17/12/2026.** Cássio decide prioridades e aprova a integração. Claude coordena, escreve contratos, revisa, publica e acompanha o CI. Codex implementa em worktree próprio (ver `CLAUDE.md`).

## Versão em uso

- Base da aplicação na `main` em `29bd5e6` (#42). O cartão **Lucro por mês**, integrado no #31, usa a leitura conciliada e mostra o resultado operacional quando a conciliação está indisponível.
- As seis fases do redesenho D-26 foram integradas (#8, #10–#12, #14 e #15). O acabamento #17–#20 e as melhorias #21–#30 incluem navegação móvel, venda rápida, ações de estoque e carregamento de telas sob demanda.
- O endereço de produção é [lote-a-lote.pages.dev](https://lote-a-lote.pages.dev), com Cloudflare Pages e Supabase na região us-west-2 (Oregon; o plano previa São Paulo, mudança fica para decisão futura). Use essa origem para conferir a configuração de Auth. O PR #16 registra a aplicação da migration VEN-HIST em produção.
- Cada entrega segue em branch própria. A integração à `main` depende de CI, revisão e autorização de Cássio (D-20).

## Entregas e validação

- **FIS-01 · Faturamento e limite do regime (D-33).** Implementado pelo Codex (gpt-6.2-sol high) em `feat/fis01-limite-mei`. A migration aditiva `20261217110000` mantém o histórico fiscal. O Financeiro mostra faturamento por competência da venda, limite proporcional e projeções, e o Início avisa a partir de 70%. Validação sintética com 2.124 testes unitários, 207 integrações e jornada Chromium em 320, 768 e 1280 px. Revisão, publicação e CI pendentes com Claude. [Contrato FIS-01](tarefas/FIS-01-LIMITE-MEI.md)
- **FIS-01 · Limite do MEI (D-33).** Integrado e publicado em 17/12 (#42, `29bd5e6`), Codex (sol high), revisado pelo Claude. Incidente: o merge foi feito antes da migration e o registro inicial gravou SQL vazio; a migration `20261217110000` foi aplicada minutos depois e o registro corrigido, sem perda de dados. Regra: aplicar e conferir a migration antes de cada merge. Em andamento: **OBR-01** central de obrigações (D-34), branch `feat/obr01-central-obrigacoes`. [Contrato FIS-01](tarefas/FIS-01-LIMITE-MEI.md) · [Contrato OBR-01](tarefas/OBR-01-CENTRAL-DE-OBRIGACOES.md)
- **FIN-04 · Caixinhas e reserva de imposto (D-32).** Integrado e publicado em 17/12 (#41, `14fec06`), implementado pelo Codex (gpt-6.2-sol high) e revisado pelo Claude. Migration `20261217100000` aplicada em produção, sem alterar lançamentos. CI verde. [Contrato FIN-04](tarefas/FIN-04-CAIXINHAS-E-RESERVA.md)
- **FIN-03 · Categorias, DAS e despesas fixas (D-31).** Integrado e publicado em 17/12 (#40, `c329c42`), implementado pelo Codex, revisado e corrigido pelo Claude (criação sem categoria preservada; teste de exportação com a coluna nova). Migration `20261217090000` aplicada em produção numa transação, sem alterar lançamentos. CI verde. [Contrato FIN-03](tarefas/FIN-03-CATEGORIAS-DAS-RECORRENTES.md)

- **FIN-02 · Retiradas e aportes (D-29).** Integrado e publicado em 17/12 (#39, `c0306cb`), migration `20261213090000` aplicada em produção. [Contrato](tarefas/FIN-02-RETIRADAS-E-APORTES.md)
- **BI-05 · Lucro após o lote pago (D-28).** Integrado e publicado em 17/12 (`54f4e01`, código em `b849093`), implementado pelo Codex e revisado pelo Claude. No Início, o lote só entra em "Lucro do mês" e "Lucro por mês" depois que o dinheiro recebido cobre o valor dele. Prejuízo confirmado de lote encerrado é descontado no mês do encerramento. Fechamentos, histórico e rankings seguem por peça, com o nome "Resultado das peças vendidas". CI verde, com os roteiros E2E do Supabase, que acharam e fizeram corrigir um estouro de largura no celular. Limitação: venda vinculada à planilha até o corte pode repetir valor em dezembro, e a tela avisa. [PR #38](https://github.com/Cassio06/lote-a-lote/pull/38) · [CI](https://github.com/Cassio06/lote-a-lote/actions/runs/50150840625) · [Contrato](tarefas/BI-05-LUCRO-APOS-LOTE-PAGO.md)
- O GitHub Actions voltou a executar os testes da aplicação em 15/12. A regressão reproduzida no Linux fazia a barra de filtros ultrapassar a janela de 320 px em Alertas. [CI que detectou o problema](https://github.com/Cassio06/lote-a-lote/actions/runs/49560060103)
- **#33 · Filtros móveis.** Correção em `9329200`, com CI Linux verde incluindo os 20 testes de navegador. [PR #33](https://github.com/Cassio06/lote-a-lote/pull/33) · [CI](https://github.com/Cassio06/lote-a-lote/actions/runs/49901166196)
- **#34 · Lotes ativos.** O cartão distingue principal pago, saldo a pagar e recuperação líquida de caixa. O BI-03 fornece os valores e a cobertura. Código curto do lote e contagem de peças vendidas seguem como propostas. [PR #34](https://github.com/Cassio06/lote-a-lote/pull/34) · [CI](https://github.com/Cassio06/lote-a-lote/actions/runs/49909126912)
- **#35 · Lucro mensal no CI.** O ensaio cobre corte e venda no mesmo mês e em meses consecutivos. [PR #35](https://github.com/Cassio06/lote-a-lote/pull/35) · [CI](https://github.com/Cassio06/lote-a-lote/actions/runs/49908143841)

## Operação

- Backup diário ativo no R2 desde 17/12: primeira cópia criptografada enviada e verificada por download ([execução](https://github.com/Cassio06/lote-a-lote/actions/runs/50164019239)). Chave privada só no PC de Cássio. Falta o ensaio de restauração separado previsto na D-13. [Roteiro](IMPLANTACAO.md)
- A abertura e a aquisição remanescente foram reportadas como confirmadas por Cássio em 13/12. A situação da reserva e da troca de senha ainda precisa de conferência no ambiente autorizado. O aceite físico segue pendente no celular, PC e notebook.
- A posição líquida completa vale para o dia atual. Fotografias patrimoniais (MIG-04), fotos (EST-04) e exportação integral reimportável estão previstas após o MVP. O CSV de contas a receber cobre as vendas operacionais.
