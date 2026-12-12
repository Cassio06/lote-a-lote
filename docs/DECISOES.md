# Decisões para Cássio

Registro inicial de 11/12/2026, vinculado à seção 16 do [documento mestre](../DOCUMENTO_MESTRE.md). As propostas têm status pendente. A inicialização privada do GitHub foi autorizada na missão. A aprovação de Cássio deve registrar ID, escolha, data e referência. Quando alterar um requisito, aprovar e versionar também o documento mestre.

## Confirmações de Cássio · 11/12/2026

- **D-02 · Plataforma e dispositivos.** Cássio aprovou o acesso pelo navegador, com o mesmo login e os mesmos dados no Galaxy S25 Ultra com Android, no PC atual e no notebook. Confirmar operações exige internet. Os três dispositivos fazem parte do aceite.
- **D-04 · Alocação de custos de lote.** Cássio aceitou na conversa a divisão manual ou proporcional com ajuste em centavos para fechar o custo total do lote. O cadastro pode ficar com a alocação pendente. O lucro de cada peça fica indisponível enquanto seu custo estiver pendente. A composição do custo direto segue D-05.
- **D-05 · Testes e reparos pré-venda.** Cássio confirmou na conversa que gastos diretos de testes e reparos feitos antes da venda entram no custo da peça correspondente, uma única vez. Exemplo aprovado de R$ 600 de custo atribuído mais R$ 50 de reparo, com custo total de R$ 650. A aprovação libera esse escopo de EST-03.
- **D-14 · Estornos, devoluções e descarte.** Cássio aprovou na conversa a proposta de NEG-04. O ajuste gerencial entra no mês da data efetiva confirmada. Saldo ainda não recebido pode ser cancelado sem caixa. Reembolso efetivo segue sua data real, o valor pago pelo cliente e as origens do dinheiro. Taxas e fretes efetivos ficam como encargo até recuperação verificada. A peça volta para avaliação com o custo total da venda original como base e acumula custos novos uma vez. O descarte reconhece o custo remanescente como perda na data efetiva e mantém a perda indisponível se o custo for desconhecido. [Exemplos](tarefas/NEG-04-PROPOSTA-D14.md).
- **D-06 · Compra e venda.** Cássio confirmou que o lucro pertence ao mês da venda e o gasto da compra fica no mês da compra. A competência da aquisição e a data do pagamento efetivo são registradas em campos próprios. A venda de peças de um mesmo PC em meses diferentes gera lucro próprio em cada mês, usando o custo atribuído às peças vendidas, com acumulado por aquisição.
- **D-07 · Rastreabilidade, rateio e competência nas trocas.** Cássio aceitou na conversa o rateio proporcional como padrão para trocar várias unidades, com ajuste manual na conferência. Os valores atribuídos às peças recebidas orientam a distribuição do custo original e da volta. Os totais fecham em centavos. Cada revenda reconhece o lucro de sua peça no mês da venda e a volta entra uma vez no caixa, na data efetiva. Permanece aberta a política de correção após confirmar uma troca.
- **D-22 · Recuperação do investimento.** Cássio aprovou mostrar o mês do lucro gerencial e a data de recuperação do investimento como medidas distintas. A volta recebida abate quanto falta recuperar na data do recebimento. Os demais recebimentos também afetam a recuperação nas suas datas efetivas. Restam os critérios do indicador definitivo para compra em parcelas e contraprestação em itens.
- **D-21 · Direção visual.** Cássio aprovou o protótipo visual em grafite e índigo, com versão clara equivalente, sidebar recolhível no PC e notebook e navegação compacta no S25 Ultra. A implementação preserva a preferência de tema do aparelho e a alternância manual. A adoção vai por incrementos com revisão no App existente. A proposta de resumo usa o topo do Painel para as prioridades do dia, com evolução e análises detalhadas abaixo ou acessíveis pela Inteligência Comercial.
- **UX-01 · Liberação das jornadas para implementação.** Após a apresentação do protótipo e a confirmação de D-04, Cássio autorizou prosseguir com a EST-01 na conversa. A validação física no notebook e no Galaxy S25 Ultra segue pendente para o aceite em dispositivos.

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
| D-07 · complementos | Proposta para correção após confirmar uma troca: registrar ajuste auditável enquanto as peças recebidas ainda estiverem em estoque e preservar os valores das vendas já registradas. | Fechar o procedimento pós-confirmação, a atribuição a lotes distintos e o tratamento de volta pendente ou maior que o custo e das despesas. |
| D-14 | Política aprovada para a NEG-04. | [Contrato de implementação](tarefas/NEG-04-CONTRATO.md) e critérios CA-16/36. |
| D-22 · complemento a D-04/D-07/D-19 | Recuperação de caixa líquida sobre principal efetivamente pago, com uma referência separada ao capital contratado. Expor obrigações remanescentes e sinais devolvíveis. Para ranking definitivo, usar a primeira data de cobertura do capital contratado por recebimentos atribuíveis líquidos, excluindo sinais ainda devolvíveis, e informar perda posterior de cobertura. O pagamento de parcela da aquisição atualiza o principal pago, sem reduzi-lo também no numerador. | Aprova comparar com ambos os referenciais e usar capital contratado na data de recuperação definitiva? Numa compra com troca, o que deve compor esse capital para comparar lotes pagos em dinheiro e lotes com contraprestação não monetária? |
| D-11, D-18 | Histórico mensal confirmado em registros próprios, quantidades ou custos ausentes nulos, custo zero sujeito a confirmação, despesas legadas reconciliadas e saldos de abertura independentes. Consolidação só após resolver sobreposição. | Aprova o desenho? A data exata de corte e os saldos reais serão aprovados antes da efetivação. |
| D-19 | Lucro realizado por competência e resultado após despesas gerais como métricas distintas. Fechamento de mês após conciliação expressa, com data e cobertura; meses parciais fora do recorde de fechados, com visão parcial própria. Ranking exibe amostra. Sugestão inicial de 3 unidades elegíveis como filtro configurável de rankings de médias e percentuais. | Aprova os conceitos e o critério de mês fechado? Qual limiar recomenda como padrão para médias e percentuais? |
| D-20 | PR para `main`, com SHA final revisado pelo Codex, verificações pertinentes aprovadas e autorização de Cássio antes de integrar. Preservar a autoria e o histórico dos incrementos. Aplicar regras no GitHub conforme capacidade da conta e autorização. | Aprova essa política e a opção de merge que preserva os commits? |

## Decisão de trabalho para FIN-01 · 11/12/2026

Com a autorização de Cássio para avançar durante sua ausência, o Codex adotou as seguintes regras para a branch de FIN-01. Cássio poderá revisá-las no resumo do trabalho.

- Frete de compra, quando declarado e diretamente vinculado ao lote antes da alocação inicial, compõe a base distribuível. Preserve o valor contratado dos produtos e mostre o frete em campo próprio. Frete já incluído no valor contratado não é somado de novo. Em aquisições com custo já confirmado, despesas posteriores exigem ajuste auditável antes de afetar a base.
- Pagamentos parciais reduzem a obrigação e afetam o caixa na data efetiva de cada pagamento. Parcelas previstas informam o saldo a pagar. Despesa geral fica vinculada à empresa. Gasto direto já incluído no custo da peça pode ter pagamento vinculado sem novo aumento no custo.
- Regras de divisão de gastos compartilhados, despesas de venda e reparos pós-venda serão especificadas nas tarefas que as utilizam.

## Decisão de trabalho para NEG-01 · 11/12/2026

- A validade inclui o dia informado, conforme o fuso da empresa. Passado o prazo, a reserva aparece vencida e mantém os itens reservados até a liberação explícita. Para encerrar, todo sinal efetivo precisa estar devolvido ou ter o saldo restante retido com confirmação e motivo.
- Sinais e complementos efetivos entram no caixa na data de recebimento. Previsões ficam em campo próprio. Devoluções efetivas saem do caixa na data registrada e apontam para o recebimento. Uma retenção mantém e classifica o movimento existente. Esses eventos não reconhecem venda ou lucro de peça.
- A conversão e o reaproveitamento de pagamentos existentes seguem para NEG-02. Essas regras de trabalho aplicam o RF-04 e os cenários CA-05/07 à primeira entrega de reservas.

## Decisão de trabalho para D-19 · 12/12/2026

Para a primeira versão, o responsável confirma explicitamente o fechamento de uma competência passada, por empresa e fonte. O fechamento registra cobertura e evidência dos dados conferidos. Alterações retroativas invalidam a elegibilidade até nova conferência e preservam o histórico. Sem dados e sem atestação de zero, o período permanece sem informação. O recorde usa lucro realizado comparável, com cobertura completa e preservação de empates.

O resultado após despesas gerais é uma métrica operacional separada. Deduz despesas gerais confirmadas e não canceladas uma vez por competência, quando tanto o lucro quanto a cobertura das despesas forem suficientes. Pagamentos, sinais, principal e parcelas já reconhecidas em outros indicadores continuam nos cálculos de origem. O legado conserva suas despesas em leitura própria até a conciliação. Para a próxima entrega de rankings, a referência inicial é de três unidades elegíveis nas médias e percentuais, com filtro configurável.

No ranking da BI-02, o lucro total usa a competência dos ajustes. Um ajuste de uma venda anterior entra na data efetiva e no grupo da venda de origem quando a atribuição é comprovada. Volume, giro, lucro médio, margem e ROI usam a coorte de vendas do período e os ajustes dessa coorte dentro do recorte. A interface mostra essas bases e sinaliza os ajustes sem atribuição e os períodos de cobertura incompleta.

A consulta de rankings usa limites iniciais de 1.830 dias e 40 páginas por seção. A tela sinaliza o recorte quando a leitura atinge o limite. A coorte exige histórico verificável por unidade e ciclo. O caixa líquido atribuído usa a data efetiva e só entra no detalhe de vendas com uma única linha atribuível. A cobertura é conferida antes e depois da paginação em requisições separadas.

A [preparação da BI-03](tarefas/BI-03-PREPARACAO.md) registra a aplicação de D-22 para comparação entre principal pago, capital contratado e recuperação líquida em lotes com evidência de origem.

## Decisão de trabalho para D-08 · 12/12/2026

Os alertas internos de estoque parado começam aos 16, 31 e 46 dias, com limites configuráveis por categoria e deduplicação por unidade, faixa e ciclo. Reservas e manutenções continuam no estoque físico e preservam a idade. Por padrão, esses estados suspendem novos avisos e retiram os alertas já abertos da fila acionável. Os alertas abertos continuam no histórico com o motivo da suspensão. Na volta à disponibilidade, reavalia-se a faixa atual, com a mesma chave de deduplicação. A política da categoria pode incluir reservados ou itens em manutenção. Quando a aplicação volta a verificar após uma pausa, o aviso destaca a faixa atual.

## Podem ser fechadas antes da tarefa afetada

| ID | Proposta | Decisão solicitada e momento |
|---|---|---|
| D-01, D-21 | Manter Hardware Manager como nome provisório. Direção visual aprovada para o início. | Validar nome definitivo e jornadas completas desktop/celular em UX-01, antes do acabamento. |
| D-08 | Alertas internos nas transições de 16, 31 e 46 dias, configuráveis por categoria. | Confirmar faixas e se itens reservados ou em manutenção geram o mesmo aviso, antes de ALT-01. |
| D-12, D-16 | Incluir cadastro manual da garantia e vencimentos básicos e fotos essenciais privadas se couberem na fundação. | Confirmar prioridade, quais fotos/documentos e seus limites de retenção antes de EST-04/GAR-01. |
| D-13 | Validar ambiente local primeiro. Avaliar preço, região, Auth, limites de banco e arquivos, HTTPS e backups antes de contratar. | Informar teto mensal, volume aproximado de fotos e objetivos de restauração antes de MVP-02. |
| D-17, D-23 · complemento patrimonial | Fotografias legadas opcionais, com categorias e escopo confirmados. Posição operacional usa caixa, estoque em uma única base, recebíveis e obrigações verificadas. Estoque estimado aparece em visão própria. Agregados históricos e lançamentos operacionais têm cobertura e datas visíveis. | Quais fotografias/categorias incluir e bens pessoais exibir? Aprova posição patrimonial líquida deduzindo contas a pagar e sinais reembolsáveis, com total disponível somente quando a cobertura for suficiente? Fechar antes de MIG-04/BI-04. |
| D-10, D-15 | Caixas separados, distribuição 50/50 configurável e notificações externas ficam na evolução. | Confirmar regras e dispositivos na fase P1. A automação de distribuição fica fora do escopo proposto. |

Dependências delegáveis como versões exatas de ferramentas, bibliotecas de cache e ordem de navegação podem ser confirmadas nas tarefas correspondentes, com justificativa e evidência de compatibilidade.
