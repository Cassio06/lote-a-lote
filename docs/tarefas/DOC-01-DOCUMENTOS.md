# DOC-01 · Documentos e comprovantes

Salve como `docs/tarefas/DOC-01-DOCUMENTOS.md`. A migration desta tarefa é `20261218090000_doc01_documents.sql`.

## Por que

Cássio quer guardar dentro do app as notas, comprovantes e documentos do CNPJ, ligados ao registro a que pertencem, para não manter uma pasta paralela. Isso também prepara o pacote do contador. Os anexos precisam ter acesso privado.

## Escopo

1. **Storage.** Crie um bucket privado `documents` no Supabase Storage. As policies de `storage.objects` devem permitir só o dono da empresa, com o caminho `company_id/aaaa/mm/<uuid>.<ext>`. Aceite PDF, JPG, PNG, WEBP, XML e TXT, com no máximo 10 MB por arquivo; rejeite o resto na tela e na policy, se possível.
2. **Tabela `documents`** (append-only):
   - id, company_id, storage_path, nome original, mime, tamanho e sha256;
   - tipo: `purchase_invoice`, `sales_invoice`, `xml`, `purchase_receipt`, `sale_receipt`, `payment_receipt`, `bank_statement`, `provenance`, `cnpj`, `tax_receipt`, `warranty`, `contract` ou `other`;
   - data de referência (mês), descrição opcional;
   - vínculo opcional com uma acquisition, sale, inventory_item, obligation ou cash_entry (FKs compostas com company_id), ou com supplier ou warranty_case, se essas tabelas existirem;
   - created_at.
   Remoção é feita por arquivamento: tabela de eventos ou coluna `archived_at` via RPC. O arquivo some da busca, mas a linha fica.
3. **RPCs idempotentes:**
   - `register_document`: valida que o vínculo pertence à empresa e que o path está dentro de `company_id/`; um sha256 repetido para o mesmo vínculo devolve o documento existente;
   - `archive_document`;
   - `query_documents`: filtros por mês, ano, tipo, vínculo (tipo e id), fornecedor e texto no nome ou na descrição; paginação.
4. **Tela.**
   - Um bloco "Documentos" reutilizável, com anexar, listar, abrir por URL assinada de curta duração e arquivar. Ele entra no detalhe da compra, no detalhe da venda, na obrigação/despesa e na ficha da unidade.
   - Uma busca geral de documentos dentro de uma tela existente (sugestão: Financeiro, aba ou seção "Documentos"), com os filtros acima. Não crie item novo no menu principal.
   - O upload mostra o progresso e o erro em texto simples. Um arquivo já anexado avisa "já anexado".
5. **Exportação:** inclua `documents` (só metadados) no export CSV existente, se houver lista de tabelas exportadas.

## Limites

- Não guarde o arquivo no banco, só no Storage.
- Não mude a regra de dinheiro de nenhuma tela.
- Nenhum documento real nos testes.

## Critério de pronto

- Testes SQL e de integração:
  - outra empresa não lê, não lista nem baixa;
  - vínculo de outra empresa é recusado;
  - o comando repetido é idempotente;
  - o arquivado some da busca;
  - mime e tamanho inválidos são recusados.
- Testes unitários do bloco (vazio, enviando, erro, lista, arquivar) e da busca.
- Conferência visual em 320, 768 e 1280 px.

## Regras comuns (valem para as três tarefas do dia)

- Trabalhe na própria branch e worktree, só com dados sintéticos. Faça commit sem push. Comece com um commit que só contém este contrato.
- Migration nova somente com a versão indicada no contrato. Ela não leva `begin;` nem `commit;` próprios, preserva os dados existentes e é aditiva. Leituras ficam restritas ao dono e a RLS forçada. Escritas passam por RPC `security definer` idempotente (`internal.begin_idempotent_command` e `complete_idempotent_command`). Tabelas são append-only, e correção é feita por estorno.
- Dinheiro sempre em centavos (bigint).
- Interface no tema escuro D-26, sem rolagem horizontal em 320 px, com alvos de no mínimo 44 px. Textos em pt-BR simples, sem jargão contábil, porque o usuário não é técnico.
- Princípio do projeto: complexidade no backend, simplicidade na tela. Não crie menus novos; encaixe nas telas que já existem.
- Antes do commit final:
  - `npm run lint`;
  - `npx tsc -b --noEmit` (é este que o CI usa; `-p .` não checa nada);
  - `npx vitest run` com `VITEST_MAX_WORKERS=4`, rodando isolados os timeouts conhecidos de ExchangesSection, OpeningConfirmation, OpeningStep e App.mig03;
  - `npm run build`;
  - se houver SQL, aplique a migration num Postgres local descartável e rode os testes de integração afetados.
- Relatório final em até 10 linhas: arquivos, testes com resultado, limitações e SHA. Se depender de decisão de produto, pare e relate em 3 linhas.
