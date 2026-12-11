# Backlog inicial

Planejamento baseado nas seções 9 e 10 do [documento mestre](../DOCUMENTO_MESTRE.md). F0-01 registrou a entrega documental. FND-01 foi aprovada tecnicamente em branch de trabalho e aguarda integração. As demais tarefas seguem seus gates e [decisões](DECISOES.md). Os pareceres e evidências ficam no [registro de revisão](REVISOES.md).

O [estado atual](ESTADO_ATUAL.md) atribui as pendências aos leads e registra a ordem de retomada. Os responsáveis trabalham por módulo, com integração em uma branch de trabalho e um parecer técnico do Codex por entrega.

## Fundação e operação

| ID · prioridade | Entrega | Depende de | Aceite e verificação independente |
|---|---|---|---|
| F0-01 · P0 | Repositório privado e documentação inicial | Acesso autenticado | CA-47. Conferir visibilidade, URL, branch, commit remoto e arquivos rastreados. |
| F0-02 · P0 | Aceite da arquitetura, do núcleo financeiro e do fluxo Git | F0-01 | Liberação registrada para o escopo local de FND-01. Registrar as aprovações restantes antes de integrar na `main` ou implementar as regras que dependem delas. |
| FND-01 · P0 | Ambiente local reproduzível, ferramentas, build, testes iniciais e interface responsiva mínima funcional | Liberação de FND-01 registrada em F0-02 | Aprovado com observação P2 no SHA `0e838481f3e3b2989263a621cb5ce4fba1f6f87b`. Instalação limpa, lint, tipos, nove testes, build e interface verificados. RNF-03/07/09/10. |
| FND-02 · P0 | Auth privada, recuperação de sessão, organização e isolamento | FND-01 | CA-18. Exercitar APIs, dados e arquivos quando habilitados com proprietário A, usuário B e visitante. Verificar escopo de funções, grants e acesso direto. RNF-01/02. |
| FND-03 · P0 | Modelagem, migrations fundacionais, contratos de comandos, eventos, linhagem e granularidade legada | FND-02 | Revisar chaves compostas, datas, precisão, dependências e invariantes. Testar migrations limpas, unicidade, rejeição de vínculos cruzados e retry com conteúdo divergente. RNF-04/05/11/13. |
| UX-01 · P0 | Wireframes e fluxos de compra, estoque, venda, troca, importação e dashboard | FND-01, D-21 | Aprovada tecnicamente no SHA `79e8ed55d6256ff75cf3fbfbd4ccfae08b09e086` e liberada por Cássio para EST-01. Validação física no notebook e no Galaxy S25 Ultra pendente. [Protótipo](ux-01/index.html) · [Parecer](REVISOES.md#aceite-técnico-da-ux-01). RNF-07/15. |
| EST-01 · P0 | Cadastro de aquisições e unidades, alocação exata manual e proporcional | FND-03, UX-01, D-04 | Aprovada tecnicamente em `263371eb6cd7e9dd1e01bcdbf27bc1e1fef2553a`. CA-01/02/14/18 e recuperação de confirmação validados. [Escopo e testes](tarefas/EST-01.md) · [Parecer](REVISOES.md#aceite-técnico-da-est-01). |
| EST-02 · P0 | Estoque, busca, filtros, ciclo, histórico de preços e movimentos | EST-01 | Aprovada tecnicamente em `7df583b22bf1257df07560e7cf419e3912715228`. CA-03/14/18. [Escopo e testes](tarefas/EST-02.md) · [Parecer](REVISOES.md#aceite-técnico-da-est-02). |
| EST-03 · P0 | Avarias, inspeções, testes, histórico de abertura e manutenção | EST-02, D-05 | Aprovada tecnicamente em `0fe667564fd27706453fbfbdeff7f9861d84862a`. CA-04/14/18. [Escopo e testes](tarefas/EST-03.md) · [Parecer](REVISOES.md#aceite-técnico-da-est-03). |
| EST-04 · Conforme D-16 | Fotos de evidências privadas | EST-03, D-16 | RNF-12/CA-18. Validar limites, acesso de empresa e exclusão autorizada. |
| FIN-01 · P0 | Obrigações de compras, despesas, caixa real e pagamentos parciais idempotentes | EST-01, D-05 | Aprovada tecnicamente em `5bb28f5`. CA-12/21. [Escopo e testes](tarefas/FIN-01.md) · [Parecer](REVISOES.md#aceite-técnico-da-fin-01). |
| NEG-01 · P0 | Reservas, sinais, cancelamento, expiração e liberação | EST-02, FIN-01, D-06 | Liberada para checkpoint de contrato. CA-05/07. Verificar sinal, reembolso, histórico, caixa e exclusividade. [Escopo e aceite](tarefas/NEG-01.md) · [Contrato](tarefas/NEG-01-CONTRATO.md). |
| NEG-02 · P0 | Venda simples e por kit, descontos, taxas, recebíveis e conversão de reserva | EST-03, NEG-01 | CA-06/08/11/15/20/22. Uma saída por unidade, um crédito do sinal, receita na entrega, caixa no pagamento, somas exatas e corrida decidida no banco. |
| NEG-03 · P0 | Trocas encadeadas com várias unidades, linhagem, entrada/saída, volta e despesas | NEG-02, D-07/D-22 | CA-09/10/51. No caso de uma peça por outra, conferir o gasto no mês da compra, a volta no caixa na data efetiva, o vínculo e o lucro no mês da revenda. Em troca com duas unidades entregues e duas recebidas, conferir vínculo de todas as linhas, uma só volta e vendas em meses diferentes pela regra aprovada em D-07. Revisar a seção 4.4 e CA-09 antes de implementar. Cobrir as duas direções da volta e a atomicidade. |
| NEG-04 · P0 | Estornos, devoluções, nova avaliação e descarte | NEG-02, NEG-03, D-14 | CA-16/36. Exercitar devolução parcial/integral, reversão auditável, caixa, custo, novo ciclo e perda. |

## Migração, inteligência comercial e entrega

| ID · prioridade | Entrega | Depende de | Aceite e verificação independente |
|---|---|---|---|
| MIG-01 · P0 | Suporte a seleção múltipla XLSX/CSV, layouts, mapeamento e preparação segura | FND-03, UX-01 | CA-24/25/26/30/34. Variar cabeçalho e posição do total, valores pt-BR, campos vazios, zero, fórmulas/cache, nome numérico e despesas. Antes do aceite, domínio efetivo sem alterações. |
| MIG-02 · P0 | Prévia editável, conflito, efetivação idempotente, proveniência, erros e reversão segura | MIG-01, D-11/D-18 | CA-25 a 30 e CA-33. Reenviar arquivo idêntico, testar similaridade em versões modificadas, validar registro histórico mensal com seleção e precisão, falha/retentativa e fonte consultável. |
| MIG-03 · P0 | Data de corte, conciliação de sobreposição e abertura de caixa, estoque e obrigações | MIG-02, FIN-01, NEG-04 | CA-29/31/43. Conferir unidades existentes, deduplicação e saldos. Desconhecidos permanecem sinalizados. |
| MIG-04 · P0 opcional ao usar | Fotografias patrimoniais privadas | MIG-02, D-17/D-23 | CA-32. Períodos reais selecionáveis, vazios excluídos, projeções identificadas, composição reconciliada e bens pessoais fora da posição empresarial. |
| MIG-05 · P0 | Ensaio privado da migração, guia final e conciliação com Cássio | MIG-03, MIG-04 quando selecionado | CA-35, com autorização para uso do ZIP real em ambiente privado. Conferir 72 candidatas, 9 incompletas e modelo vazio conforme diagnóstico. Registrar divergências sem efetivação automática. |
| BI-01 · P0 | Contrato de métricas, evolução mensal, faturamento, lucro e recordes | NEG-04, MIG-02, D-19 | CA-36/37/43/45/50. Vender peças do mesmo PC com lucros de R$ 500 e R$ 1.000 em meses sucessivos. Conferir cada mês, o acumulado de R$ 1.500 no PC e o custo reconhecido uma vez por unidade vendida. Conferir fechado/parcial, empate, ausência, reversão e fonte. |
| BI-02 · P0 | Rankings de volume, giro, sell-through, lucro total/unitário, margem e ROI | BI-01, D-19 | CA-38/39/40/44/45. Comparar unidades elegíveis, média/mediana, retornos ponderados, exclusões e coorte de 9/15 = 60%. |
| BI-03 · P0 | Desempenho de aquisições, recuperação líquida, capital remanescente e projeções | BI-01, NEG-03, D-22 | CA-09/41. Separar aberto, encerrado fisicamente e financeiramente. Conferir cadeia, parcelas, sinais e ranking por lucro, ROI e prazo. |
| BI-04 · P0 | Dashboard, evolução patrimonial, filtros, detalhe e exportação | BI-02/03, MIG-03, MIG-04 quando selecionado, ALT-01, D-23 | CA-42/43/46. Reconciliar cartões, gráficos, rankings, exportações e detalhe. Ações reais, patrimônio por base/escopo e testes dos filtros no PC/celular. |
| ALT-01 · P0 | Alertas internos e capital parado | EST-02, NEG-04, D-08 | CA-13/14. Cruzar faixas 16/31/46, verificar frequência, deduplicação por ciclo, repetição de rotina e resolução na saída. |
| GAR-01 · Conforme D-12 | Garantias cadastradas e vencimentos | NEG-04, ALT-01, D-12 | Validar termos/prazos manuais, vínculo ao item, eventos de suporte, alertas e tratamento da devolução. |
| MVP-01 · P0 | Sincronização, sessão, fluxo completo e experiência em dispositivos | BI-04, MIG-05, GAR-01/EST-04 quando incluídos | CA-17/18/20/46. Testar no Galaxy S25 Ultra com Android, no PC atual e no notebook de Cássio. Verificar fluxo de compra, troca e venda, reconsulta entre aparelhos, reconexão, sessão expirada, teclado/toque, conflitos e instalação onde suportada. |
| MVP-02 · P0 | Exportação consistente, backup/restauração, acesso e aceite | MVP-01, D-13 | CA-19, RNF-06/09. Restaurar banco e objetos de teste e conferir contagens, relações, saldo e escopo. Avaliar hosting e HTTPS com Cássio sem contratação ou deploy antecipados. |
| EVO-01 · P1 | Múltiplas contas, transferências, notificações externas e demais evoluções aprovadas | Aceite MVP, D-10/D-15 | CA-23 para transferências. Notificações exigem prova de entrega por dispositivo. |

Em todos os marcos, CA-48/49 aplicam-se ao histórico e à integração. Testes unitários são a base para fórmulas e datas. Testes de integração com banco verificam concorrência, permissões, migrations e efeitos financeiros. Use E2E para fluxos completos e evidências manuais para acessibilidade, conciliação e teste entre dispositivos.
