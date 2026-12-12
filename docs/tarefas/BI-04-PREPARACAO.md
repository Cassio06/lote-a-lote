# BI-04 · Painel, filtros e exportação

O Início assume a função de Painel. O topo resume a situação do negócio e as ações do dia. A visão mensal, os rankings e o desempenho das aquisições permanecem acessíveis pela Inteligência. Referências em RF-11 §3.11, RF-10 e CA-42, CA-43 e CA-46 do Documento Mestre.

## Fontes e recortes

| Área | Fonte e comportamento |
| --- | --- |
| Resultado e série por competência | BI-01. Usa o fechamento revalidado para identificar meses comparáveis. Receita, custo, lucro e resultado após despesas gerais têm cobertura própria. |
| Caixa, recebíveis e obrigações | FIN-01 e saldos de abertura aplicáveis. Preserva data efetiva de caixa e a posição de cada saldo. |
| Estoque e capital parado | EST-02 e ALT-01. Separa custo, preço anunciado e estimativa confirmada. Alertas acionáveis mantêm os estados de suspensão e a trilha do módulo. |
| Giro, rankings e desempenho | BI-02 e BI-03. Usa amostra, exclusões e bases de cálculo das respectivas consultas. A recuperação do desembolso e a cobertura do contratado aparecem separadas. |
| Patrimônio empresarial | Caixa, estoque em uma única base, recebíveis e obrigações verificados, conforme D-23. Uma eventual fotografia histórica tem data, base e escopo próprios. Itens pessoais permanecem fora da posição empresarial. |

O período de vendas por competência, a janela de caixa e a data da posição de estoque são explicitados. Cada filtro informa onde se aplica. Ao abrir um indicador, o detalhe recebe o mesmo recorte suportado. A exportação usa a consulta exibida, com escopo, fonte, cobertura e valores distinguíveis entre zero, conhecido parcial e indisponível.

## Consolidação e dados faltantes

- Operacional e legado podem ser consultados separadamente. O consolidado só é calculado para o recorte em que a data de corte, a cobertura e as decisões registradas na MIG-03 permitem eliminar a sobreposição. Competência atravessada ou não conciliada fica sinalizada. A MIG-05 valida o fluxo com os dados reais.
- A posição operacional e as fotografias de patrimônio usam fontes distintas. A seleção de fotografias históricas depende da adoção da MIG-04. Quando faltar cobertura, mostre os componentes conhecidos e a lacuna.
- Preserve centavos exatos. Fechamento, ranking e recorde usam o mesmo conjunto elegível e exibem o motivo quando a métrica fica indisponível.

## Entrega e provas

1. Contrato e leitores reutilizam os módulos existentes. Rastreie a origem e a cobertura do valor do cartão até detalhe e exportação.
2. Use a direção visual aprovada em D-21. Organize ações e prioridades no topo e mantenha controles de período, fonte e comparação acessíveis por teclado e toque.
3. Prove filtros, janela, troca de fonte, dado legado sobreposto, custo ausente e zero, exportação coerente e navegação até registros reais de teste. Em 320 e 1280 px, confira que os atalhos levam às jornadas, o recorte acompanha a navegação e os dados do outro usuário ou empresa ficam isolados.
