# EST-03 · Inspeção, avarias, testes e manutenção

Implemente em `feat/est-03` a partir do checkpoint que introduz este documento em `origin/feat/est-02`. Use RF-03, a parte aplicável de RF-02, seção 4.2 e CA-04/14/18 do [documento mestre](../../DOCUMENTO_MESTRE.md). Consulte [D-05](../DECISOES.md) e preserve os fluxos aprovados de aquisição e estoque. Leia as referências de Supabase, finanças e interface apenas conforme a necessidade.

## Entrega

- No detalhe da unidade, permita registrar inspeção, avaria estética ou funcional com gravidade e descrição, abertura física com motivo e executor, teste com resultado, duração e temperatura quando aplicáveis, e manutenção com estado antes/depois. Aceite ausência de avaliação, abertura ou teste. Permita resolver ou reclassificar avaria por novo evento ligado ao anterior. Preserve a linha do tempo original e o vínculo com o lote.
- Use as situações existentes de avaliação, disponível e em manutenção nas transições pertinentes, sempre com ação explícita. Concluir manutenção mantém a peça no estoque físico e altera disponibilidade conforme a avaliação. Preserve a distinção entre condição física e situação operacional. Mantenha reservas, saídas, devoluções e descarte nos respectivos fluxos. Dispositivos e layout seguem UX-01. Evidências fotográficas ficam para EST-04.
- Registre gastos diretos confirmados com teste ou reparo pré-venda na unidade, em centavos. Use a estrutura de custos por evento prevista na modelagem, com uma fonte autoritativa e vínculo ao evento na mesma transação. Preserve `allocated_cost_cents` como custo atribuído da compra. Mostre custo de aquisição, custos diretos e custo total quando houver base completa. Custo desconhecido ou alocação pendente permanece indisponível para apuração definitiva. Distinga ausência de zero declarado. Mantenha lançamentos de caixa, fretes, despesas compartilhadas e pós-venda fora deste escopo.
- Reuse o padrão aprovado de comandos autenticados, evento imutável, RLS e referências por empresa. Derive o ator da sessão, exija vínculo ativo e valide elegibilidade, versão, valores e datas no banco. Trate concorrência e resposta incerta sem repetir evento ou custo. Preserve o contexto da revisão e o contrato de reconciliação existente.

## Aceite

1. Registre inspeção, abertura e limpeza de GPU com R$ 50 de custo sobre base de R$ 600. Confira evento, referência de custo única, custo atribuído ainda de R$ 600 e total de R$ 650. Exerça registro sem custo, zero declarado e custo de aquisição desconhecido ou pendente.
2. Registre uma avaria, depois resolva ou reclassifique. Verifique autoria, data de negócio e histórico após recarga. Valide estados de teste e abertura, as transições permitidas e a apresentação da unidade nos totais físico e disponível.
3. Em Supabase efêmero, confira rollback, conflito de concorrência, retentativa com mesma chave, resposta incerta e isolamento entre duas empresas. Visitante, conta sem vínculo e vínculo revogado não devem escrever. Inclua prova de que a migration preserva registros pré-existentes e de que as operações EST-01/02 continuam funcionando.
4. Verifique cadastro, detalhe e histórico em desktop e celular, com teclado, foco, erros recuperáveis e confirmação de custo. Use dados sintéticos e informe tamanhos testados e se houve emulação.

Antigravity implementa, executa lint, tipos, build, testes e integração real e publica somente a branch da tarefa. Informe SHA remoto, CI, resumo do diff e limitações. Codex revisa antes do próximo marco.
