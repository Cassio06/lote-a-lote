# Changelog

## Em planejamento

### 18/12 · Fechamento, pacote do contador, patrimônio e estorno

- Fechamento do mês mostra o que precisa resolver e o que vale conferir antes de fechar, com justificativa, e oferece gerar o pacote do contador.
- Pacote do contador em ZIP no Financeiro: resultado do mês, faturamento do MEI, movimentações, estoque, impostos e documentos.
- Aba Patrimônio em Inteligência, mês a mês e por ano.
- Despesa paga por engano pode ter o pagamento desfeito, com motivo.
- Recuperação aparece em qualquer compra (kit, PC e lote); avisos mais claros no Início.

### DOC-01 · Documentos e comprovantes

- Notas, recibos, comprovantes e documentos do CNPJ podem ser anexados à compra, à venda, à despesa e à unidade, com acesso privado. O Financeiro ganhou a busca por mês, tipo, fornecedor e texto.

### DRE-01 · Resultado do mês

- Nova aba "Resultado do mês" em Inteligência: receita, custo das peças vendidas, taxas, fretes, impostos, contador, garantias e outras despesas, por mês e por ano, com comparação, margens e evolução de 12 meses.

### LOT-01 · Recuperação do lote em Aquisições

- A lista de Aquisições mostra quanto cada lote já recuperou, com barra e situação (Lote pago, quanto falta ou prejuízo no encerramento), e o detalhe da compra ganha o bloco "Lucro do lote".

### INI-01 · Indicadores do Início

- O Início ganhou, no topo, uma faixa com Caixa (e quanto está livre fora das caixinhas), Estoque a custo, Reserva de imposto (com o que falta guardar no ano) e Limite do MEI, com cor pela faixa de aviso. Cada cartão abre a tela que explica o número.
- Sem percentual da reserva ou sem limite cadastrado, o cartão pede a configuração. Se uma leitura falhar, só aquele cartão avisa e oferece "Tentar de novo". Não há consulta nem tabela nova: o Estoque usa a leitura do Painel.
### CMP-01 · Compra rápida e situações da unidade

- Compra rápida cadastra uma unidade em uma tela com pagamento à vista ou vencimento, fornecedor opcional e detalhes recolhidos.
- Unidades em teste mantêm o custo em estoque e ficam indisponíveis para venda. A retirada para uso próprio retira o custo do estoque e admite estorno com motivo no histórico.
- Retiradas e aportes mostra o custo das unidades retiradas em cada mês, separado dos movimentos em dinheiro.

### GAR-02 · Custo real das garantias

- A ficha da venda registra os custos de cada atendimento como despesas de garantia pagas ou a pagar. Despesas abertas e sem baixa podem ser canceladas com motivo.
- A aba Garantias da Inteligência mostra custos por tipo, categoria e produto, devoluções, atendimentos e a parcela do faturamento consumida pelas garantias no período.

### MENU-01 · Menu enxuto

- O menu passa de 10 para 7 itens: Início, Estoque, Aquisições, Vendas, Financeiro, Inteligência e Importação. Nenhuma tela foi removida.
- Vendas ganha as abas Vendas, Reservas e Trocas. Estoque ganha as abas Estoque e Alertas, com a contagem de avisos na fila. As abas funcionam com setas, Home e End e rolam na horizontal em telas estreitas.
- Todo botão ou aviso que levava a Reservas, Trocas ou Alertas abre o item pai com a aba certa selecionada.
- No celular, a barra de baixo mostra Início, Estoque, Vendas e Financeiro; Aquisições, Inteligência e Importação ficam em "Mais".

### FOR-01 · Fornecedores e procedência das compras

- Compras ganhou uma aba de fornecedores, com busca, ficha, arquivamento e vínculo manual com compras antigas.
- O cadastro e o detalhe da compra permitem associar um fornecedor e registrar a procedência. Essas alterações preservam contas a pagar, caixa, custos e fechamentos.
- O CPF ou CNPJ é opcional e validado. A ficha mostra o documento completo e as listas mostram o documento mascarado.

### SIM-01 · Simulador de crescimento

- A tela de Análises ganhou a seção "Simulador". Compara até 3 cenários, em MEI ou Microempresa (Simples), com faturamento, crescimento mensal, margem, despesas, impostos, honorários, reserva e retirada. Mostra o resultado do mês 1 e de 12 meses, o quanto sobra para reinvestir e avisa quando o MEI passa do limite anual informado na simulação.
- É estimativa gerencial: o cálculo é local, em centavos inteiros, sem banco de dados. Os cenários ficam salvos neste navegador, com o botão "Restaurar exemplo". Se a visão mensal já tiver meses completos, "Usar meus últimos 3 meses" preenche faturamento e margem do primeiro cenário.

### OBR-01 · Central de obrigações do MEI

- O Financeiro reúne DAS a pagar ou cadastrar, confirmações do relatório mensal e da DASN-SIMEI e lembretes recorrentes. O Início destaca até três pendências.
- Vendas normais e rápidas registram se houve emissão de nota fiscal. É possível corrigir esse registro no detalhe da venda.
- O relatório mensal separa receitas com e sem documento fiscal e oferece impressão, PDF pelo navegador e CSV. A preparação anual mostra a receita para copiar e permite registrar se houve empregado.

### FIS-01 · Faturamento do ano e limite do regime

- O Financeiro mostra o faturamento operacional líquido por mês, o limite anual e o restante. O enquadramento e os limites por ano têm histórico, com limite proporcional quando o regime começa durante o ano.
- O painel projeta os meses em que o faturamento pode alcançar o limite e o teto de tolerância. O Início exibe um aviso a partir de 70% do limite usado.

### FIN-04 · Caixinhas e reserva de imposto · 17/12/2026

- O Financeiro mostra o Caixa livre e quatro caixinhas. Movimentos e estornos reorganizam os saldos sem alterar o extrato de caixa.
- A reserva de imposto mostra o recomendado pelo faturamento, os recebimentos, o valor guardado, o uso e quanto falta no ano. O percentual tem vigência por mês e pode começar com 4% em janeiro de 2027.

### FIN-03 · Categorias, DAS e despesas fixas · 17/12/2026

- O Financeiro permite classificar despesas antigas, filtrar por categoria e conferir os totais de cada competência. Os CSVs de caixa e contas a pagar incluem a categoria.
- Despesas fixas geram contas em aberto ao entrar no Financeiro. Meses fechados ficam de fora. É possível editar, encerrar ou pular uma ocorrência sem pagamento.
- O atalho do DAS do MEI sugere janeiro de 2027 e vencimento no dia 20 do mês seguinte. O valor é informado pelo usuário.

### FIN-02 · Retiradas e aportes · 17/12/2026
O Financeiro agora registra retiradas e aportes do titular, com totais mensais e estorno pelo motivo informado. Esses movimentos afetam apenas o caixa.

### BI-05 · Lucro depois da recuperação do lote · 17/12/2026

- O Início mostra o que excedeu a compra e o frete de entrada, conforme o dinheiro volta. O prejuízo confirmado entra no mês do encerramento. Com dados incompletos, o cartão avisa e não desconta a perda.
- O histórico mantém o lucro da planilha. No corte, soma-se o lucro dos lotes do app. As análises mantêm o resultado das peças vendidas.
- Lotes ativos e detalhes mostram a recuperação sobre a meta e o lucro do lote. Cálculo de leitura sobre os dados já consultados, sem alteração no banco.

### Reservas e sinais · 11/12/2026

- NEG-01 recebeu aceite técnico em `31a8b3d`. Reservas retiram unidades do estoque disponível, sinais e devoluções aparecem no caixa, e a liberação exige tratar sinal pendente. A validação do App com Supabase confirmou a recuperação após perda da resposta.

### Contas a pagar e caixa efetivo · 11/12/2026

- FIN-01 recebeu aceite técnico em `5bb28f5`. Compras distinguem frete incluído, adicional e ausente. Obrigações, despesas e pagamentos parciais geram movimentos só na data efetiva. A confirmação protege contra reenvio e a busca paginada permite liquidar custos diretos antigos. A validação independente incluiu o App conectado ao Supabase efêmero.

### Equipe de desenvolvimento e ferramentas de frontend · 11/12/2026

- Claude Code assume o frontend. Antigravity lidera backend e integração. Codex define contratos e revisa o resultado integrado. O [estado atual](docs/ESTADO_ATUAL.md) registra responsáveis, checkpoints e retomada.
- O ambiente de frontend do Claude Code tem cinco skills oficiais e cinco específicas do projeto. As entradas do Claude reaproveitam o conteúdo compartilhado. Playwright CLI 0.1.26 e Chromium foram exercitados em sessão local.

### Inspeção, avarias e manutenção · 11/12/2026

- EST-03 recebeu aceite técnico na branch de trabalho. Inspeções, avarias, testes e reparos ficam no histórico da peça. Gastos diretos pré-venda entram uma única vez no custo total. A revisão confirmou validação de dados, precisão monetária e concorrência.

### Consulta de estoque e histórico de preços · 11/12/2026

- EST-02 recebeu aceite técnico na branch de trabalho. A entrega inclui busca, filtros, totais de estoque físico e disponível, detalhe com origem navegável e alteração auditável de preço anunciado. A revisão confirmou a proteção contra sobrescrita concorrente e a distinção entre datas válidas e idade indisponível.

### Aquisições e alocação de custos · 11/12/2026

- EST-01 recebeu aceite técnico na branch de trabalho. O cadastro de aquisições registra unidades físicas e sua origem, permite alocação manual ou proporcional em centavos ou registro pendente, e recupera confirmações de resultado incerto. A validação nos aparelhos físicos e a integração à `main` estão pendentes.

### Protótipo das jornadas · 11/12/2026

- A UX-01 recebeu aceite técnico no SHA `79e8ed5` após a verificação de navegação, filtros, importação seletiva, vínculos e caixa no protótipo. A validação das jornadas por Cássio e a decisão sobre alocação de custo dos lotes antecedem a implementação de compras e estoque.

### Ferramentas de agentes · 11/12/2026

- Configuradas seis skills oficiais com revisões fixadas e cinco skills do projeto para Codex e Antigravity. O [guia de uso](.agents/README.md) documenta os gatilhos e a restauração local, incluindo Playwright CLI e Chromium.

### Início da fundação · 11/12/2026

- Cássio aprovou a direção visual e autorizou o primeiro incremento de fundação em branch de trabalho.
- O Antigravity implementou a base local em React, TypeScript, Vite e Tailwind, com navegação responsiva e controle de tema. O Codex verificou instalação limpa, lint, tipos, nove testes e build. FND-01 foi aprovada tecnicamente com uma observação não bloqueante na branch de trabalho.

### Esclarecimentos de uso e troca · 11/12/2026

- Aprovado o acesso pelo navegador com um login e dados sincronizados no Galaxy S25 Ultra, no PC atual e no notebook, com internet para confirmar operações.
- Confirmadas trocas com várias peças entregues e recebidas em uma negociação. O gasto da compra pertence ao mês da compra. Na troca de uma peça por outra, o lucro final pertence ao mês de revenda. A apuração de vendas em meses diferentes e a atribuição por lote aguardam validação.
- Documento mestre v0.3.1 registra a apuração mensal por peças vendidas, o lucro da troca de uma unidade por outra no mês da revenda e a recuperação do investimento em métrica separada. Acrescentados CA-50 e CA-51.

### Marco documental inicial · 11/12/2026

- Preservada a versão 0.3.0 do documento mestre fornecido pelo proprietário.
- Registrados arquitetura proposta, decisões pendentes, backlog, critérios de revisão e guia inicial de operação.
- Preparados README, processo de contribuição, templates de issue e PR e exclusões de dados locais.

O marco inicia a Fase 0. A numeração do documento mestre identifica revisões dos requisitos. Versões da aplicação serão registradas após entregas verificadas.
