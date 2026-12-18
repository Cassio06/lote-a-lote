# Handoff

**Atualizado em 18/12/2026.** Cássio decide prioridades e aprova a integração. Claude coordena, escreve contratos, revisa, publica e acompanha o CI. Codex implementa em worktree próprio (ver `CLAUDE.md`).

## Versão em uso

- Base da aplicação na `main` após o #59 (FIX-03). Em 18/12 entraram #51 a #59; migrations até `20261218150000` aplicadas em produção antes de cada merge, sem alterar dados.
- As seis fases do redesenho D-26 foram integradas (#8, #10–#12, #14 e #15). O acabamento #17–#20 e as melhorias #21–#30 incluem navegação móvel, venda rápida, ações de estoque e carregamento de telas sob demanda.
- O endereço de produção é [lote-a-lote.pages.dev](https://lote-a-lote.pages.dev), com Cloudflare Pages e Supabase na região us-west-2 (Oregon; o plano previa São Paulo, mudança fica para decisão futura). Use essa origem para conferir a configuração de Auth. O PR #16 registra a aplicação da migration VEN-HIST em produção.
- Cada entrega segue em branch própria. A integração à `main` depende de CI, revisão e autorização de Cássio (D-20).

## Entregas e validação

- **FEC-01 · Fechamento ampliado (D-45).** Codex (sol high) e Claude Sonnet (alto) após o limite do Codex, revisado pelo Claude Opus. Migration `20261218140000`: lista do mês no servidor (`query_month_closing_checklist`) dentro da revisão BI-01; bloqueia só compra com rateio pendente; atenções exigem justificativa gravada na observação do fechamento (`confirm_bi01_period_closing_with_checklist`); a RPC antiga segue sem a lista, por compatibilidade. Atalho para o pacote do contador. [Contrato](tarefas/FEC-01-FECHAMENTO-AMPLIADO.md)
- **EXP-01 · Pacote do contador (D-44).** Antigravity (Neon alto), revisado pelo Claude. ZIP no navegador com LEIA-ME, DRE, faturamento MEI, movimentos, estoque atual, DAS e documentos; CSV pt-BR. Sem migration. Limitação: estoque é a posição atual. Integrado em 18/12 (#56). [Contrato](tarefas/EXP-01-PACOTE-DO-CONTADOR.md)
- **PAT-01 · Patrimônio mês a mês (D-43).** Claude Sonnet (alto), revisado pelo Claude Opus (soma líquida de estornos corrigida). Migration `20261218120000` (`query_monthly_equity`). Limitações: custo passado pelo rateio atual; cerca de 1 s por mês lido. Integrado em 18/12 (#55). [Contrato](tarefas/PAT-01-PATRIMONIO-MENSAL.md)
- **FIN-05 · Desfazer pagamento de despesa.** Antigravity (Neon alto), revisão crítica do Claude. Migration `20261218110000`: estorno append-only (`reverse_financial_settlement`), só para despesa geral. Integrado em 18/12 (#54). [Contrato](tarefas/FIN-05-ESTORNO-DE-BAIXA.md)
- **FIX-01 · Correções da revisão REV-01.** Codex (sol medium), revisado pelo Claude. Recuperação em todos os tipos de compra (produção só tem kit e PC), releitura após criar ou alocar, estados de erro do Estoque e ressalva do Caixa sem abertura conferida no Início, aviso de taxa ou frete em duplicidade na DRE. Achado da REV-01 sem correção de código: lançar a mesma taxa na venda e como despesa conta duas vezes. Integrado em 18/12 (#53). [Contrato](tarefas/FIX-01-CORRECOES-REV-01.md)
- **DOC-01 · Documentos e comprovantes (D-42).** Codex (sol high), revisado pelo Claude. Bucket privado `documents` (10 MB; PDF, imagens, XML, TXT), tabela append-only com arquivamento, vínculo com compra, venda, unidade, obrigação, lançamento, fornecedor ou garantia; busca no Financeiro. Migration `20261218090000`. Limitações: os arquivos do Storage não entram no backup diário (só os metadados); upload sem registro deixa objeto órfão. Integrado em 18/12 (#52), migration aplicada antes do merge; bucket e policies conferidos em produção. [Contrato](tarefas/DOC-01-DOCUMENTOS.md)
- **DRE-01 · Resultado do mês (D-41).** Claude Sonnet (alto), revisado pelo Claude Opus. Migration `20261218100000` só de leitura (`query_income_statement`), aba "Resultado do mês" em Inteligência. Custo vem da evidência do BI-01. Limitações: planilha antiga e sinal retido viram aviso; venda sem custo entra na receita com aviso; lê o BI-01 mês a mês (até 36). Integrado em 18/12 (#51), migration aplicada antes do merge. [Contrato](tarefas/DRE-01-RESULTADO-DO-MES.md)
- **17/12 (#38–#50):** BI-05 lucro após o lote pago, FIN-02 retiradas e aportes, FIN-03 categorias e DAS, FIN-04 caixinhas e reserva, FIS-01 limite do MEI (incidente: merge antes da migration, corrigido em minutos), OBR-01 obrigações e nota fiscal, SIM-01, FOR-01, MENU-01, GAR-02, CMP-01 compra rápida, INI-01 indicadores do Início e LOT-01 recuperação em Aquisições. Detalhes nos PRs e em `docs/tarefas/`.

## Operação

- Backup diário ativo no R2 desde 17/12: primeira cópia criptografada enviada e verificada por download ([execução](https://github.com/Cassio06/lote-a-lote/actions/runs/50164019239)). Chave privada só no PC de Cássio. Falta o ensaio de restauração separado previsto na D-13. [Roteiro](IMPLANTACAO.md)
- A abertura e a aquisição remanescente foram reportadas como confirmadas por Cássio em 13/12. A situação da reserva e da troca de senha ainda precisa de conferência no ambiente autorizado. O aceite físico segue pendente no celular, PC e notebook.
- A posição líquida completa vale para o dia atual. Fotografias patrimoniais (MIG-04), fotos (EST-04) e exportação integral reimportável estão previstas após o MVP. O CSV de contas a receber cobre as vendas operacionais.

## Próximos passos

- **Revisão final (18/12).** Três revisões independentes (Codex: banco e segurança; Sonnet: telas; Antigravity: consistência entre relatórios) sem bloqueios. Correções publicadas: **FIX-02** (#58, migration `20261218150000`: faturamento MEI e reserva = cobrado − devoluções, data de caixa da garantia, comprovante de baixa estornada no fechamento, conciliação de documentos, campos do pacote do contador) e **FIX-03** (#59, 14 ajustes de tela). Lançamentos antigos de garantia pagos na hora mantêm a data do registro.
- Pendentes de Cássio: instalar o Docker Desktop para o ensaio de restauração com o backup real; gerar a chave S3 do Storage para incluir os arquivos dos documentos no backup diário. Ideias depois: fotografia histórica do estoque, leitura mais rápida da DRE e do patrimônio (BI-01 mês a mês), área só leitura para o contador.
