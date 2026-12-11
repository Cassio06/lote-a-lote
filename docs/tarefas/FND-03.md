# FND-03 · Modelagem fundacional do banco

## Instruções para o Antigravity

Prepare a base relacional para que um PC comprado por Cássio tenha peças individualmente identificáveis e rastreáveis até a aquisição. A base deve preservar o isolamento já comprovado em FND-02 e permitir os próximos fluxos sem antecipar políticas financeiras pendentes. A entrega é de banco, contratos e testes. A interface atual continua com o escopo de autenticação e fundação.

- **Repositório privado** [Cassio06/hardware-manager](https://github.com/Cassio06/hardware-manager)
- **Base da implementação** `422759ce891ab07098e06318ebe72016f6c510dc`, em `origin/feat/fnd-02`
- **Branch de implementação** `feat/fnd-03`. Consulte este prompt em `git show origin/docs/fnd-03:docs/tarefas/FND-03.md`.

Preserve os arquivos e commits existentes. Se a branch de implementação já existir, confira seu estado e use o trabalho existente. Compare a entrega contra o SHA base indicado. Use somente dados fictícios e ambientes locais ou efêmeros de CI. Mantenha integrações à `main`, alterações de acesso e deploy sob autorização de Cássio.

## Entrega

1. **Modelo revisável.** Documente as relações, o que cada entidade representa e a responsabilidade por cada valor ou registro. Mapeie a entidade de empresa do documento mestre para `companies` e reaproveite `company_memberships`. Proponha uma forma de ligar aquisição e futuras negociações mantendo uma única fonte para o valor contratado. Documente como uma futura troca poderá ligar várias unidades e diferentes lotes de origem, sem obrigar pares fixos nem duplicar resultados. Preserve a distinção entre origem de um item, eventos físicos e valores monetários.
2. **Migrations aditivas.** Crie a base mínima para aquisições, unidades físicas vinculadas e seu histórico de eventos. Cada unidade tem identidade própria e SKU único por empresa. Use integridade referencial composta por empresa nas relações internas, de modo que o banco recuse vínculo cruzado até em uma gravação administrativa equivocada. Guarde o instante do registro em separado da data de negócio. Registros históricos precisam preservar identidade, origem e autor ou fonte. Evite exclusões em cascata de aquisições ou unidades que já tenham histórico. Preserve a migration da FND-02.
3. **Autorização no banco.** Aplique RLS e grants mínimos usando o vínculo ativo por empresa que já existe. As tabelas expostas precisam impedir escrita direta do cliente enquanto os comandos de negócio forem implementados em tarefas posteriores. O membro ativo só lê sua empresa. Visitante, usuário sem vínculo e membro revogado ficam sem acesso aos dados operacionais. Funções e tabelas internas ficam fora da API pública. Mostre a proteção das novas tabelas e a ausência de regressão na FND-02.
4. **Contrato de comandos e histórico.** Prepare uma base interna para registrar a identidade de uma solicitação, escopada pela empresa e pelo tipo de comando. Defina como o comando compara a mesma chave e o mesmo conteúdo, rejeita uma reutilização com conteúdo divergente e guarda resultado e efeitos na mesma transação. Cubra o comportamento com teste executável no banco, inclusive duas confirmações concorrentes dentro do ambiente de teste. Evite antecipar RPCs públicos de estoque, vendas ou pagamentos.
5. **Precisão e histórico legado.** Documente valores exatos em centavos de BRL ou decimal exato com fronteira de serialização definida. Campo ausente pode permanecer desconhecido. Zero declarado deve sobreviver ao armazenamento. Preserve data exata, competência apenas mensal e data desconhecida como estados distintos no contrato do legado, sem preencher um dia fictício. Respeite a origem da linha e mantenha separado o histórico importado e o fluxo operacional. O importador e suas tabelas de preparação ficam para MIG.

**Decisões em aberto.** Registre as alternativas de D-04, D-05, D-07, D-14 e D-22 que afetam a modelagem. Preserve as regras já confirmadas sobre competência e caixa. A FND-03 prepara relações e mecanismos de consistência. Fórmulas de custo, regra de rateio em troca com várias unidades, política de estorno e recuperação de capital serão fechadas antes dos fluxos que dependem delas.

## Critérios de aceite

| Critério | Evidência exigida |
|---|---|
| FND-03.1 · Migrations | Aplicar as migrations FND-02 e FND-03 em Supabase descartável. Exercitar tanto instalação limpa quanto atualização desde a fundação de FND-02, preservando empresa e vínculo de teste existentes. |
| FND-03.2 · Isolamento e integridade · RNF-04 | Exercitar empresas A e B, visitante, usuário sem vínculo e vínculo revogado. Acesso cruzado e escrita pelo cliente devem falhar. Um vínculo administrativo com identidades de empresas diferentes também deve falhar pela integridade referencial. |
| FND-03.3 · Origem e histórico · RNF-05 | Usar um PC fictício com duas peças. Atribuir SKUs distintos, consultar a mesma aquisição de origem e registrar um evento por item. Demonstrar que SKU duplicado na própria empresa é recusado, que empresas podem ter códigos iguais e que vínculo cruzado de evento falha. |
| FND-03.4 · Repetição e dados exatos · RNF-04/11/13 | Uma chave repetida com o mesmo conteúdo reaproveita o resultado e uma repetição divergente é rejeitada. Duas tentativas concorrentes produzem um único resultado persistido. Demonstrar centavos exatos e zero distinto de ausente nos campos que fizerem parte da migration. Documentar os cenários de período conhecido, data incompleta e origem de histórico. |
| FND-03.5 · Reprodutibilidade | Registrar ambiente, comandos, resultados e limitações. Preservar as verificações de FND-02 e aproveitar o workflow de Supabase que já existe. Repetir lint, tipos, testes e build. |

## Ambiente e devolutiva

O Docker deste PC está funcional. Use um Supabase isolado de teste. Preserve a instância local `hardware-manager` e seus volumes. Para recriar ou atualizar a base de teste, use um identificador de projeto e uma diretoria descartáveis, ou o runner efêmero do GitHub Actions. Confirme o destino antes de rodar migrations ou comandos que recriem a base. O fluxo técnico está descrito nas referências oficiais. [Migrations locais do Supabase](https://supabase.com/docs/guides/local-development/database-migrations) · [Constraints em PostgreSQL 17](https://www.postgresql.org/docs/17/ddl-constraints.html) · [Tipos numéricos exatos em PostgreSQL](https://www.postgresql.org/docs/17/datatype-numeric.html)

Entregue branch e SHA, ordem das migrations, esquema e contratos, comandos com resultados reais, URL do CI e decisões pendentes. Publique somente a branch da tarefa, preserve a autoria e compare o PR com `feat/fnd-02` enquanto a `main` estiver no marco inicial. Consulte o [documento mestre](../../DOCUMENTO_MESTRE.md), a [arquitetura proposta](../ARQUITETURA.md) e o [fluxo de revisão](../../CONTRIBUTING.md).
