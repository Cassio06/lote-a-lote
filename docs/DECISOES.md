# Decisões para Cássio

Registro inicial de 11/12/2026, vinculado à seção 16 do [documento mestre](../DOCUMENTO_MESTRE.md). As propostas têm status pendente. A inicialização privada do GitHub foi autorizada na missão. A aprovação de Cássio deve registrar ID, escolha, data e referência. Quando alterar um requisito, aprovar e versionar também o documento mestre.

## Confirmações de Cássio · 11/12/2026

- **D-02 · Plataforma e dispositivos.** Cássio aprovou o acesso pelo navegador, com o mesmo login e os mesmos dados no Galaxy S25 Ultra com Android, no PC atual e no notebook. Confirmar operações exige internet. Os três dispositivos fazem parte do aceite.
- **D-04 · Alocação de custos de lote.** Cássio aceitou na conversa a divisão manual ou proporcional com ajuste em centavos para fechar o custo total do lote. O cadastro pode ficar com a alocação pendente. O lucro de cada peça fica indisponível enquanto seu custo estiver pendente. A composição do custo direto segue D-05.
- **D-05 · Testes e reparos pré-venda.** Cássio confirmou na conversa que gastos diretos de testes e reparos feitos antes da venda entram no custo da peça correspondente, uma única vez. Exemplo aprovado de R$ 600 de custo atribuído mais R$ 50 de reparo, com custo total de R$ 650. A aprovação libera esse escopo de EST-03.
- **D-06 · Compra e venda.** Cássio confirmou que o lucro pertence ao mês da venda e o gasto da compra fica no mês da compra. A competência da aquisição e a data do pagamento efetivo são registradas em campos próprios. A venda de peças de um mesmo PC em meses diferentes gera lucro próprio em cada mês, usando o custo atribuído às peças vendidas, com acumulado por aquisição.
- **D-07 · Rastreabilidade e competência nas trocas.** O MVP deve registrar várias unidades entregues e recebidas em uma mesma negociação, com volta quando houver. O vínculo preserva a origem das unidades recebidas. Na troca de uma unidade por outra, o lucro final entra no mês da revenda e a volta entra uma vez no cálculo. Para várias unidades recebidas, falta fechar o rateio e a apuração quando forem vendidas em meses diferentes.
- **D-22 · Recuperação do investimento.** Cássio aprovou mostrar o mês do lucro gerencial e a data de recuperação do investimento como medidas distintas. A volta recebida abate quanto falta recuperar na data do recebimento. Os demais recebimentos também afetam a recuperação nas suas datas efetivas. Restam os critérios do indicador definitivo para compra em parcelas e contraprestação em itens.
- **D-21 · Direção visual.** Cássio aprovou o estilo do esboço. A interface usa grafite no tema escuro, azul cobalto para ações, verde para ganhos e âmbar para atenção. O padrão acompanha o tema do aparelho, com opção manual. No PC e notebook, navegação lateral e espaço para tabelas. No S25 Ultra, navegação inferior, ações confortáveis ao toque e um acesso direto para nova operação quando os fluxos estiverem disponíveis.
- **UX-01 · Liberação das jornadas para implementação.** Após a apresentação do protótipo e a confirmação de D-04, Cássio autorizou prosseguir com a EST-01 na conversa. A validação física no notebook e no Galaxy S25 Ultra segue pendente para o aceite em dispositivos.

## Confirmações de Cássio · 12/12/2026

- **D-11 e D-18 · Histórico das planilhas e despesas antigas.** Cássio aprovou o desenho em 12/12/2026. O histórico mensal das planilhas fica em registros próprios, separado da operação do app. Quantidades e custos ausentes ficam nulos, nunca zero. Custo zero só vale quando confirmado. Os saldos de abertura de caixa, a receber e a pagar são registrados à parte. As despesas antigas sem vínculo a peça entram como despesas gerais do mês em que ocorreram: reduzem o resultado após despesas daquele mês e não são abatidas do lucro de nenhuma peça.
- **D-11 · Corte e sobreposição.** Cássio esclareceu que a migração é uma passagem única. Tudo o que está anotado nas planilhas até a data de corte vai para o app, as planilhas são abandonadas e, daí em diante, os lançamentos são feitos só no app. Não há período lançado nas duas fontes. A data de corte é a da migração e pode cair no meio de um mês. Nesse caso, o mês do corte soma o histórico até a data e a operação do app depois dela, e o Painel identifica esse mês como de transição. A data real e os saldos de abertura continuam sendo aprovados por Cássio na efetivação (MIG-05).
- **D-23 · Posição líquida da empresa.** Cássio aprovou em 12/12/2026: posição líquida = caixa + estoque pelo custo + a receber − a pagar − sinais de reservas reembolsáveis. O total só aparece quando a cobertura é suficiente. Caso contrário, o Painel mostra os componentes e marca o total como incompleto. O valor estimado de revenda do estoque fica numa visão própria e nunca é somado à posição.
- **D-17 · Fotografias patrimoniais e bens pessoais.** As fotografias patrimoniais históricas (MIG-04) ficam para depois do MVP, e a evolução patrimonial começa na data de corte. Bens pessoais não entram na posição da empresa.
- **D-13 · Hospedagem, custos e backup.** Cássio delegou a escolha da hospedagem ao Claude e aprovou a política de backup em 12/12/2026. Site estático (build do Vite) no **Cloudflare Pages**, com HTTPS automático, publicação a partir do GitHub e prévias por branch. Banco, Auth e RPCs no **Supabase, região São Paulo (sa-east-1), plano Free**. **Teto de gasto: R$ 0 por mês.** Cássio recusou o Pro por custo; reavaliar só se a operação crescer e Cássio pedir. Backup: **cópia diária**, **retenção de 30 dias**, **RPO de 24 h** e **RTO de até 4 h**. Como o Free não oferece backup recuperável, a cópia é própria: um workflow diário no GitHub Actions faz o dump completo, criptografa antes de sair do runner e guarda num bucket privado do **Cloudflare R2**, na cota gratuita, sem dumps em artefatos. O mesmo acesso diário evita a pausa do Free por inatividade; se pausar, o projeto é reativado pelo painel. Alerta quando o banco passar de 70% do limite do plano. Teste de restauração periódico com os ensaios automatizados do MVP-02. Domínio próprio é opcional (`*.pages.dev` atende). Contratação, deploy e conexão de contas (Cloudflare, R2 e Supabase) exigem autorização explícita de Cássio no momento da execução.
- **D-19 · Lucro, mês fechado e rankings.** Cássio aprovou em 12/12/2026: lucro das vendas e resultado após despesas gerais são números separados; um mês só conta como fechado após a conferência confirmada no app, e meses parciais ficam fora de recordes como "melhor mês"; rankings de médias e percentuais pedem no mínimo 3 unidades vendidas, ajustável.
- **D-24 · Meses antigos no recorde.** Cássio aprovou em 12/12/2026: meses do histórico das planilhas e o mês de transição disputam o "melhor mês de lucro" quando estão completos (sem custo ausente nem conflito) e fechados no app. Vale a regra de fechamento da D-19.
- **D-25 · Saldo de abertura que não será recebido.** Cássio aprovou em 12/12/2026: quando um valor a receber da abertura não vai ser pago (cliente sumiu ou dívida perdoada), ele é baixado como perda. O valor sai do a receber e entra como prejuízo no resultado após despesas do mês em que a perda foi registrada, separado do lucro das peças e sem mexer no caixa. O mesmo vale, ao contrário, para um valor a pagar que o credor perdoou, que entra como ganho no resultado após despesas.
- **Equipe · Codex de volta.** Em 12/12/2026 Cássio pediu para dividir as tarefas com o Codex, despachadas pelo Orca, para poupar o limite do Claude. Claude coordena e revisa; o Codex implementa em worktree próprio e revisa as entregas do Claude.
- **D-20 · Integração na `main`.** Cássio aprovou em 12/12/2026 um único PR da ponta das branches empilhadas para a `main`, que só entra com o CI verde, a revisão final do diff pelo Claude (com o Codex fora, a revisão independente fica com ele) e a autorização de Cássio. Depois disso, cada tarefa nova vira um PR pequeno com o mesmo critério. Sem force-push e com autoria e histórico preservados.
- **F0-02 · Aceite formal da base.** Cássio aprovou em 12/12/2026 a arquitetura (React, Vite, Supabase Auth, PostgreSQL com RLS e RPCs atômicas e idempotentes), o núcleo financeiro (centavos exatos, lucro por competência e caixa pela data efetiva) e o fluxo Git.
- **D-12 · Garantias no MVP (GAR-01).** Entra a versão básica: prazo manual por venda, data de vencimento, alerta antes do vencimento e registro de atendimento. Cobrança e integração com fabricante ficam fora.
- **Escopo após o MVP.** Fotos privadas das peças (EST-04), restauração da rolagem e do cartão de origem na volta do ranking ao Painel, e exportação completa e reimportável dos dados.
- **CA-19 · Exportação.** O backup do banco, já provado pelos ensaios do MVP-02, junto com os CSVs de estoque, caixa efetivo e contas a pagar (RF-08), atende ao CA-19 no MVP.

## Confirmações de Cássio · 13/12/2026

- **D-26 · visual:** o app inteiro adota o esboço "B, refinado e acabado", que substitui a direção visual da D-21. O tema é só escuro, sem seletor. Do esboço A ficam os lotes em cartões no celular e uma frase curta de resumo no Início. A meta de ROI e a busca Ctrl+K ficam fora. A entrega é feita em fases por área (VIS-01 a VIS-06), uma branch e um PR por fase.
- **D-27 · histórico legado:** março a dezembro de 2026, das planilhas, continuam como histórico legado. As vendas legadas aparecem na aba "Histórico (planilhas)" de Vendas e entram nos rankings por produto. Caixa e estoque operacionais não mudam, e nenhuma data é inventada. Dezembro fica como legado, com conciliação explícita na abertura, cujo corte é 12/12/2026.

## Confirmações de Cássio · 17/12/2026

- **D-28 · lucro só depois do lote pago:** no Início, "Lucro do mês" e "Lucro por mês" só contam um lote depois que o dinheiro recebido cobrir o valor dele, com o frete de entrada. Vale para os lotes já cadastrados. Venda a prazo conta no recebimento. O resultado por peça da D-06 continua em Análises, nos fechamentos, no recorde e nos rankings, com o nome "Resultado das peças vendidas". Cássio faz a divisão entre ele e a empresa por conta própria; o app não divide nem registra retiradas. Falta decidir se o prejuízo de um lote encerrado desconta o lucro do mês; por ora ele só aparece. [Desenho](superpowers/specs/2026-12-17-lucro-apos-lote-pago-design.md) · [Contrato](tarefas/BI-05-LUCRO-APOS-LOTE-PAGO.md)

## Liberação de FND-01 · 11/12/2026

Cássio autorizou o início após validar a direção visual. Para FND-01, o Codex registra React, TypeScript, Vite e Tailwind como base de trabalho. Supabase Auth e PostgreSQL permanecem como direção de backend, sujeitos às tarefas de autenticação e modelagem. O primeiro incremento entrega somente ambiente local, ferramentas e interface responsiva mínima.

A autorização abre a branch de trabalho e a preparação do prompt. O aceite dos detalhes financeiros, da migração, das permissões de produção e da política de integração continua registrado por decisão. A liberação de FND-01 não inclui integração à `main`, deploy ou contratação.

## Necessárias para aprovar o plano e iniciar a fundação

| ID | Proposta | Decisão solicitada |
|---|---|---|
| D-02, D-03 | PWA responsiva, online para confirmar operações. React, TypeScript, Vite e Tailwind formam a base de FND-01, em ambiente local isolado. Supabase Auth e PostgreSQL permanecem como direção do backend. | Validar configuração de Auth e banco nas tarefas seguintes. Registrar os navegadores no roteiro de testes. |
| D-09 | Uma conta de proprietário provisionada com recuperação de acesso. Empresa e associação no banco, RLS e arquivos privados. | Aprova acesso somente ao proprietário e esse modelo de isolamento? |
| D-05 · complementos | Avaliar frete de aquisição e gastos compartilhados no custo da compra. Deduzir desconto, taxa e frete de venda uma vez. Exibir despesas gerais em resultado operacional separado. | Confirmar tratamento de fretes, gastos compartilhados, despesas de venda e despesas gerais. Para reparo pós-venda, é adequado lançar despesa vinculada à venda no período do evento? |
| D-06 | Competência mensal confirmada para compra e venda. O marco operacional proposto para a venda é a entrega/saída confirmada. Recebimentos alteram caixa e saldo, com sinal reaproveitado na conversão. | Aprova o marco de entrega/saída e o tratamento do sinal? |
| D-07 | Para várias unidades recebidas, dividir custo e volta proporcionalmente aos valores atribuídos e confirmados por Cássio, com saldo exato em centavos. Apurar o lucro proporcional no mês de cada venda e exibir também o resultado acumulado da negociação. Oferecer confirmação explícita da divisão por origem quando as peças entregues vierem de compras diferentes. | Aprova esse rateio? Antes de implementar os cenários afetados, fechar o tratamento de volta ainda pendente ou maior que o custo, despesas e detalhes da atribuição a lotes distintos. |
| D-14 | Devolução, estorno e descarte com eventos compensatórios. Aplicar o efeito gerencial no período do evento confirmado, identificando a venda original. Separar reembolso parcial, reversão de venda e retorno físico após avaliação. | Aprova registrar ajustes no mês do evento? Qual é a base de custo remanescente ao reintegrar uma unidade e como tratar perda parcial ou integral em descarte? |
| D-22 · complemento a D-04/D-07/D-19 | Recuperação de caixa líquida sobre principal efetivamente pago, com uma referência separada ao capital contratado. Expor obrigações remanescentes e sinais devolvíveis. Para ranking definitivo, usar a primeira data de cobertura do capital contratado por recebimentos atribuíveis líquidos, excluindo sinais ainda devolvíveis, e informar perda posterior de cobertura. O pagamento de parcela da aquisição atualiza o principal pago, sem reduzi-lo também no numerador. | Aprova comparar com ambos os referenciais e usar capital contratado na data de recuperação definitiva? Numa compra com troca, o que deve compor esse capital para comparar lotes pagos em dinheiro e lotes com contraprestação não monetária? |
| D-11, D-18 | **Aprovadas em 12/12/2026**, com migração única e sem sobreposição (ver as confirmações de 12/12/2026). | A data de corte e os saldos reais são aprovados na efetivação da MIG-05. |
| D-19 | **Aprovada em 12/12/2026** (ver as confirmações de 12/12/2026). | — |
| D-20 | **Aprovada em 12/12/2026**: PR para `main` com CI verde, revisão final do diff pelo Claude enquanto o Codex estiver fora e autorização de Cássio. Preservar autoria e histórico. | — |

## Decisão de trabalho para FIN-01 · 11/12/2026

Com a autorização de Cássio para avançar durante sua ausência, o Codex adotou as seguintes regras para a branch de FIN-01. Cássio poderá revisá-las no resumo do trabalho.

- Frete de compra, quando declarado e diretamente vinculado ao lote antes da alocação inicial, compõe a base distribuível. Preserve o valor contratado dos produtos e mostre o frete em campo próprio. Frete já incluído no valor contratado não é somado de novo. Em aquisições com custo já confirmado, despesas posteriores exigem ajuste auditável antes de afetar a base.
- Pagamentos parciais reduzem a obrigação e afetam o caixa na data efetiva de cada pagamento. Parcelas previstas informam o saldo a pagar. Despesa geral fica vinculada à empresa. Gasto direto já incluído no custo da peça pode ter pagamento vinculado sem novo aumento no custo.
- Regras de divisão de gastos compartilhados, despesas de venda e reparos pós-venda serão especificadas nas tarefas que as utilizam.

## Decisão de trabalho para NEG-01 · 11/12/2026

- A validade inclui o dia informado, conforme o fuso da empresa. Passado o prazo, a reserva aparece vencida e mantém os itens reservados até a liberação explícita. Para encerrar, todo sinal efetivo precisa estar devolvido ou ter o saldo restante retido com confirmação e motivo.
- Sinais e complementos efetivos entram no caixa na data de recebimento. Previsões ficam em campo próprio. Devoluções efetivas saem do caixa na data registrada e apontam para o recebimento. Uma retenção mantém e classifica o movimento existente. Esses eventos não reconhecem venda ou lucro de peça.
- A conversão e o reaproveitamento de pagamentos existentes seguem para NEG-02. Essas regras de trabalho aplicam o RF-04 e os cenários CA-05/07 à primeira entrega de reservas.

## Padrões da versão inicial da abertura (MIG-03) · 12/12/2026 · para revisão de Cássio

Adotados durante a autonomia da madrugada para a primeira persistência da abertura (`mig-03-initial-defaults.v1`). Valem só para a versão inicial, não resolvem D-11/D-18 e estão registrados em [MIG-03-EFETIVACAO](tarefas/MIG-03-EFETIVACAO.md) §1. A **data de corte real e os valores reais de caixa, a receber e a pagar continuam abertos** (`MIG03-CUTOFF-REAL`) e nada aqui os codifica. Cássio pode mudar qualquer padrão: isso gera nova versão de padrões, sem editar aberturas já gravadas.

- Fotografia de fim do dia no fuso da empresa, corte inclusivo. O mês atravessado permanece separado, com atestação explícita e sem dia inventado.
- Uma abertura por empresa, imutável por operação comum e com recibo auditável. Correção futura exige evento compensatório próprio, sem apagamento nem segunda abertura.
- Três naturezas de saldo com confirmação explícita e caixa único. Zero só com atestação e caixa de abertura negativo bloqueado. Detalhe a pagar e a receber é opcional e soma exatamente o total. Saldo inicial não é entrada, pagamento nem recebimento.
- Peça reservada fica em revisão, sem criar reserva, sinal ou caixa. Unidade nova e vínculo de unidade existente são separados, valores da planilha não alteram o estoque vinculado e custo e data nulos são preservados.
- Vínculo de sobreposição estritamente 1:1. Divergência permanece pendente, fora do total conciliado, com as duas fontes consultáveis. O resultado após ajustes pós-venda fica fora do contrato de gravação.

## Podem ser fechadas antes da tarefa afetada

| ID | Proposta | Decisão solicitada e momento |
|---|---|---|
| D-01, D-21 | Manter Lote a Lote como nome provisório. A direção visual da D-21 foi substituída pela D-26 em 13/12/2026. | Validar nome definitivo e jornadas completas desktop/celular em UX-01, antes do acabamento. |
| D-08 | Alertas internos nas transições de 16, 31 e 46 dias, configuráveis por categoria. | Confirmar faixas e se itens reservados ou em manutenção geram o mesmo aviso, antes de ALT-01. |
| D-12, D-16 | Incluir cadastro manual da garantia e vencimentos básicos e fotos essenciais privadas se couberem na fundação. | Confirmar prioridade, quais fotos/documentos e seus limites de retenção antes de EST-04/GAR-01. |
| D-13 | **Aprovada em 12/12/2026**: Cloudflare Pages e Supabase São Paulo no plano Free, com teto de R$ 0; backup próprio diário criptografado no R2, retenção de 30 dias, RPO de 24 h e RTO de 4 h. Ver as confirmações de 12/12/2026. | Autorizar o deploy e a conexão das contas no momento da execução. |
| D-17, D-23 · complemento patrimonial | **Aprovadas em 12/12/2026**: fórmula da posição líquida com total só com cobertura suficiente; fotografias (MIG-04) após o MVP; sem bens pessoais. | — |
| D-10, D-15 | Caixas separados, distribuição 50/50 configurável e notificações externas ficam na evolução. | Confirmar regras e dispositivos na fase P1. A automação de distribuição fica fora do escopo proposto. |

Dependências delegáveis como versões exatas de ferramentas, bibliotecas de cache e ordem de navegação podem ser confirmadas nas tarefas correspondentes, com justificativa e evidência de compatibilidade.
