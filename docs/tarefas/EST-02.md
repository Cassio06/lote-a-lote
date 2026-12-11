# EST-02 · Consulta de estoque e histórico de preço

Implemente na branch `feat/est-02` a partir do checkpoint que introduz esta tarefa em `origin/feat/est-01`. Use RF-02, CA-03, CA-14 e CA-18 do [documento mestre](../../DOCUMENTO_MESTRE.md) e a jornada de estoque de [UX-01](../ux-01/README.md). O checkpoint técnico de EST-01 validou a base de aquisições, unidades, alocação e confirmação. Preserve esses fluxos.

## Entrega

- Na aplicação autenticada, acrescente a seção Estoque com busca por modelo, marca, categoria e SKU. Inclua filtros por origem, condição, situação, idade e faixa de preço anunciado. Ajuste paginação, ordenação estável e contagem ao conjunto filtrado. Deixe evidente o escopo dos totais e sinalize campos ausentes. Preserve filtros ao abrir um item e voltar.
- Mostre separadamente estoque físico e disponível. Um item reservado, em manutenção ou aguardando avaliação continua físico e fica fora do disponível. Vendido, trocado e descartado ficam fora dos dois totais. Use a data real de entrada para calcular a idade no fuso de negócio. Sem data válida, mostre indisponível. Exiba situação com texto e mantenha custo pendente, zero declarado e preço ausente identificáveis.
- O detalhe mostra a ficha da unidade, origem navegável até a aquisição, datas, condições, custos, preço atual e eventos registrados. Use o histórico existente e apresente o ciclo atual com os fatos já disponíveis. As transições de inspeção, manutenção, reservas, vendas, trocas, devoluções e descarte pertencem às tarefas próprias. Faixas de alerta dependem de D-08 e ALT-01.
- Permita alterar o preço anunciado em centavos e revisar antes de confirmar. Atualize o preço e registre o histórico de valor anterior e novo, autor e data no mesmo comando transacional e idempotente. Preserve custos, resultado realizado, caixa e status físico. Proteja a concorrência contra sobrescrita silenciosa e trate confirmação de resultado incerto com os contratos já aprovados na EST-01. Reuse RLS e escrita pelo comando autorizado, com o ator derivado da sessão. Documente novos privilégios e migrations aditivas quando aplicável.

## Aceite

1. Consulte estoque via aplicação e Supabase real. Cubra dois itens idênticos com SKUs distintos, busca por cada atributo solicitado, filtros combinados e vazios, paginação além do limite da API e retorno do detalhe com filtros preservados.
2. Confira estoque físico e disponível com reservas, manutenção e avaliação entre os itens físicos, e unidades vendidas, trocadas e descartadas fora dos dois totais. Teste preço zero, preço ausente, custo pendente e idade desconhecida sem inventar valor ou data.
3. Confira navegação item → aquisição e histórico antes/depois de editar preço. Teste rejeição de dados inválidos, preço anterior e novo exatos, alteração concorrente com conflito controlado e retentativa sem duplicar eventos. Comprove que a edição preserva custo, status e demais registros.
4. No Supabase efêmero real, confirme isolamento de duas empresas em busca, totais, detalhe e comando, além de bloqueio de visitante, conta sem vínculo e vínculo revogado. Valide leitura de registros anteriores, migrations e regressão dos fluxos EST-01.
5. Confira desktop e mobile em 1280, 1024, 390 e 320 px com teclado, foco, carregamento, vazio e erro recuperável. Exercite busca, filtro, detalhe, retorno e confirmação de preço. Indique se os testes foram emulados.

Execute lint, tipos, testes, build e CI com Supabase real. Publique somente `feat/est-02`, com autoria preservada, SHA remoto, evidências e limitações. Use dados sintéticos. Preserve mudanças do proprietário no workspace. O Codex revisa a entrega antes do avanço.
