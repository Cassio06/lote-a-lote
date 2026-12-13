# Guia inicial de operação

Este roteiro descreve a preparação prevista para a migração e para o aceite do MVP. Os procedimentos executáveis serão registrados conforme as tarefas forem verificadas.

## Preparar a migração

Use o [roteiro de conferência da MIG-05](tarefas/MIG-05-PREPARACAO.md) para registrar contagens, divergências e totais no ensaio privado. Na primeira passagem, pare na prévia de histórico e de abertura.

1. Guarde as planilhas originais em local privado. Defina com Cássio a data de corte operacional, o período histórico coberto e a posição de abertura de caixa, estoque físico, contas a receber e a pagar.
2. No assistente, escolha arquivos e abas, revise o período sugerido e selecione as linhas. Confirme se representam venda histórica, estoque atual, operação aberta ou pendência. Use o assistente para corrigir campos e fazer vínculos com dados existentes.
3. Reconcilie o custo e a receita com os totais de referência da planilha, as despesas e o escopo de cada campo. Dê tratamento explícito a valores ausentes, zeros, conjuntos, taxas repetidas e registros de pagamento desconhecidos.
4. Revise o impacto antes de confirmar. As vendas mensais importadas preservam a competência conhecida. Uma linha com data exata desconhecida mantém granularidade mensal. Entrada de caixa, estoque ativo e obrigações exigem confirmação própria.
5. Após a confirmação, consulte a origem dos registros e o relatório do lote. Resolva pendências ou conflitos identificados na importação. Para corrigir dados efetivados, preserve o registro original e use a ação compensatória apropriada.
6. Se optar pelas fotografias patrimoniais, revise períodos, classificações e categorias, e concilie o agregado com seus itens. Valide o escopo pessoal/empresarial e a natureza de cada posição.

## Conferir operação e relatórios

- Registre o custo contratado da aquisição e os pagamentos com suas datas efetivas. Confira os custos atribuídos antes de usar lucro por item.
- Antes de confirmar uma venda ou troca, confira itens, descontos, taxas, entrega, pagamentos e obrigações. Termine uma reserva tratando explicitamente seu sinal.
- Reconcilie o mês em duas leituras. Use a competência dos eventos para o lucro gerencial e a data efetiva para as entradas e saídas de caixa. Abra os registros de origem dos indicadores para explicar as diferenças.
- Use uma base por posição patrimonial e revise o período, cobertura e sinalização de meses incompletos ao comparar.

## Conferir a operação em aparelhos físicos

Use uma empresa de teste com dados sintéticos. Registre a versão, o aparelho, o navegador e o resultado de cada jornada. Use o Galaxy S25 Ultra, o PC e o notebook previstos no MVP-01.

1. **Sincronização (CA-17).** Abra o mesmo item no PC e no celular. No PC, altere o preço anunciado. No celular, volte à aba, confira o novo preço e o histórico. Repita com a conexão do celular interrompida, volte a ficar online e confira a atualização sem reenviar uma operação.
2. **Escopo (CA-18).** Em outra sessão de teste, abra o Estoque e o Painel de uma segunda empresa. Confira que as unidades, buscas e indicadores da primeira empresa não aparecem. Feche a sessão e confira que os dados anteriores saem da tela.
3. **Venda e troca (CA-20).** Cadastre uma aquisição de teste e percorra a venda de um kit e uma troca. Confira valores, data, custo, unidades e revisão. No celular, use toque, mude a orientação se necessário e verifique que os campos e ações ficam acessíveis enquanto o teclado está aberto. No PC e notebook, percorra as ações com Tab e Enter.
4. **Painel (CA-46).** Escolha uma competência e uma categoria, abra o detalhe de um ranking e volte ao Painel. Confira que o recorte reaparece, que o CSV e o JSON usam essa mesma consulta e que os indicadores parciais trazem o motivo.

## Exportar e recuperar

Na validação, exporte estoque, transações e relatórios com filtros conhecidos e reconcilie totais e contagens com a interface. Uma exportação de leitura se destina à conferência. A recuperação íntegra depende de um backup do banco, dos objetos privados e da configuração documentada.

Para o aceite de restauração, use ambiente separado, compare contagens, vínculos, amostras de resultados, acesso a arquivos e políticas por empresa, e registre data e resultado. Cássio aprova os prazos de retenção, periodicidade e objetivos de recuperação antes da entrada em produção.
