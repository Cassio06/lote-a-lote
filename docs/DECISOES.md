# Decisões para Cássio

Registro inicial de 11/12/2026, vinculado à seção 16 do [documento mestre](../DOCUMENTO_MESTRE.md). As propostas têm status pendente. A inicialização privada do GitHub foi autorizada na missão. A aprovação de Cássio deve registrar ID, escolha, data e referência. Quando alterar um requisito, aprovar e versionar também o documento mestre.

## Confirmações de Cássio · 11/12/2026

- **D-02 · Dispositivos.** O uso será exclusivo de Cássio no Galaxy S25 Ultra com Android, no PC atual e no notebook. Os três fazem parte do aceite de uso real e sincronização. Stack, funcionamento online e navegadores ainda aguardam confirmação.
- **D-06 · Compra e venda.** Cássio confirmou que o lucro pertence ao mês da venda e o gasto da compra fica no mês da compra. A competência da aquisição e a data do pagamento efetivo são registradas em campos próprios. O resultado da venda considera seu custo associado.
- **D-07 · Rastreabilidade e competência na troca de uma peça por outra.** A unidade recebida fica vinculada à entregue. A volta movimenta o caixa quando liquidada. O lucro final da peça original entra no mês da venda da unidade recebida, conforme confirmado por Cássio. O reconhecimento intermediário proposto no documento mestre v0.3.0 deve ser revisto para esse cenário. O escopo das trocas com várias peças permanece em definição.

## Necessárias para aprovar o plano e iniciar a fundação

| ID | Proposta | Decisão solicitada |
|---|---|---|
| D-02, D-03 | Uma PWA responsiva, online para escritas, com React, TypeScript, Vite, Tailwind, Supabase Auth e PostgreSQL. Fundar em ambiente local isolado e validar os três dispositivos confirmados. | Aprova a stack e o funcionamento online? Os navegadores serão registrados no roteiro de testes. |
| D-09 | Uma conta de proprietário provisionada com recuperação de acesso. Empresa e associação no banco, RLS e arquivos privados. | Aprova acesso somente ao proprietário e esse modelo de isolamento? |
| D-04, D-05 | Alocação manual ou por maior resto em centavos. Capitalizar entrada e manutenção direta confirmadas antes da saída. Deduzir desconto, taxa e frete de venda uma vez. Exibir despesas gerais no resultado operacional separado. | Aprova essa classificação? Frete de compra e testes/reparos pré-venda entram no custo quando ligados a uma unidade ou lote? Para reparo pós-venda, é adequado lançar despesa vinculada à venda no período do evento? |
| D-06 | Competência mensal confirmada para compra e venda. O marco operacional proposto para a venda é a entrega/saída confirmada. Recebimentos alteram caixa e saldo, com sinal reaproveitado na conversão. | Aprova o marco de entrega/saída e o tratamento do sinal? |
| D-07 | Na troca de uma peça por outra, manter o vínculo e atribuir o lucro da cadeia ao mês da revenda, conforme confirmado. No relatório de origem, a proposta de fórmula considera valor de revenda e volta líquida, deduzindo custo original e despesas diretas. | Fechar a composição do custo e confirmar se o MVP precisa aceitar várias peças, inclusive compradas em negociações diferentes, na mesma troca. |
| D-14 | Devolução, estorno e descarte com eventos compensatórios. Aplicar o efeito gerencial no período do evento confirmado, identificando a venda original. Separar reembolso parcial, reversão de venda e retorno físico após avaliação. | Aprova registrar ajustes no mês do evento? Qual é a base de custo remanescente ao reintegrar uma unidade e como tratar perda parcial ou integral em descarte? |
| D-22 · complemento a D-04/D-07/D-19 | Recuperação de caixa líquida sobre principal efetivamente pago, com uma referência separada ao capital contratado. Expor obrigações remanescentes e sinais devolvíveis. Para ranking definitivo, usar a primeira data de cobertura do capital contratado por recebimentos atribuíveis líquidos, excluindo sinais ainda devolvíveis, e informar perda posterior de cobertura. O pagamento de parcela da aquisição atualiza o principal pago, sem reduzi-lo também no numerador. | Aprova comparar com ambos os referenciais e usar capital contratado na data de recuperação definitiva? Numa compra com troca, o que deve compor esse capital para comparar lotes pagos em dinheiro e lotes com contraprestação não monetária? |
| D-11, D-18 | Histórico mensal confirmado em registros próprios, quantidades ou custos ausentes nulos, custo zero sujeito a confirmação, despesas legadas reconciliadas e saldos de abertura independentes. Consolidação só após resolver sobreposição. | Aprova o desenho? A data exata de corte e os saldos reais serão aprovados antes da efetivação. |
| D-19 | Lucro realizado por competência e resultado após despesas gerais como métricas distintas. Fechamento de mês após conciliação expressa, com data e cobertura; meses parciais fora do recorde de fechados, com visão parcial própria. Ranking exibe amostra. Sugestão inicial de 3 unidades elegíveis como filtro configurável de rankings de médias e percentuais. | Aprova os conceitos e o critério de mês fechado? Qual limiar recomenda como padrão para médias e percentuais? |
| D-20 | PR para `main`, com SHA final revisado pelo Codex, verificações pertinentes aprovadas e autorização de Cássio antes de integrar. Preservar a autoria e o histórico dos incrementos. Aplicar regras no GitHub conforme capacidade da conta e autorização. | Aprova essa política e a opção de merge que preserva os commits? |

## Podem ser fechadas antes da tarefa afetada

| ID | Proposta | Decisão solicitada e momento |
|---|---|---|
| D-01, D-21 | Manter Hardware Manager como nome provisório. Direção visual original em português, com wireframes desktop/celular para as jornadas principais. | Validar nome, navegação e direção visual com os wireframes em UX-01, antes do acabamento. |
| D-08 | Alertas internos nas transições de 16, 31 e 46 dias, configuráveis por categoria. | Confirmar faixas e se itens reservados ou em manutenção geram o mesmo aviso, antes de ALT-01. |
| D-12, D-16 | Incluir cadastro manual da garantia e vencimentos básicos e fotos essenciais privadas se couberem na fundação. | Confirmar prioridade, quais fotos/documentos e seus limites de retenção antes de EST-04/GAR-01. |
| D-13 | Validar ambiente local primeiro. Avaliar preço, região, Auth, limites de banco e arquivos, HTTPS e backups antes de contratar. | Informar teto mensal, volume aproximado de fotos e objetivos de restauração antes de MVP-02. |
| D-17, D-23 · complemento patrimonial | Fotografias legadas opcionais, com categorias e escopo confirmados. Posição operacional usa caixa, estoque em uma única base, recebíveis e obrigações verificadas. Estoque estimado aparece em visão própria. Agregados históricos e lançamentos operacionais têm cobertura e datas visíveis. | Quais fotografias/categorias incluir e bens pessoais exibir? Aprova posição patrimonial líquida deduzindo contas a pagar e sinais reembolsáveis, com total disponível somente quando a cobertura for suficiente? Fechar antes de MIG-04/BI-04. |
| D-10, D-15 | Caixas separados, distribuição 50/50 configurável e notificações externas ficam na evolução. | Confirmar regras e dispositivos na fase P1. A automação de distribuição fica fora do escopo proposto. |

Dependências delegáveis como versões exatas de ferramentas, bibliotecas de cache e ordem de navegação podem ser confirmadas nas tarefas correspondentes, com justificativa e evidência de compatibilidade.
