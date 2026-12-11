# MIG-02 · Preparação do contrato de confirmação

Proposta de trabalho baseada na [RF-10](../../DOCUMENTO_MESTRE.md#310-importação-assistida-e-migração-de-dados-das-planilhas--rf-10-p0), no [modelo de histórico legado](../MODELAGEM_BANCO.md) e nas decisões D-11/D-18. A base de integração será o SHA aprovado de MIG-01. Entrada em produção, regras ainda abertas e corte de migração continuam sujeitos ao aceite de Cássio.

## Recorte e responsabilidades

- Antigravity especifica o contrato compilável em `src/migration/` com a entrada revisada, o resultado por linha, os conflitos e a recuperação de confirmação. Depois implementa as migrations aditivas, serviços, integração no App e testes em Supabase efêmero.
- Claude trabalha em `src/components/migration/` após o checkpoint do contrato. A partir da prévia existente, prepara edição e revisão de linha, conferência de despesas, seleção, conflitos, revisão final e relatório do lote. A interface informa efeitos antes de confirmar e consulta o resultado pela mesma chave quando a resposta é incerta.
- Codex revisa contrato e revisão integrada. O shell fica sob responsabilidade do Antigravity. Alterações nas telas compartilhadas só entram após a conferência do contrato. Histórico patrimonial e estoques e saldos iniciais têm escopo próprio em MIG-03/04.

## Proposta para o contrato

- Entrada com seleção explícita, identidade e proveniência de cada linha, versão do mapeamento, campos originais usados e valores revisados. O servidor valida dinheiro em centavos, precisão de competência, subtotais, classificações e vínculo à mesma empresa. Autoria, instante e escopo são derivados da sessão no servidor.
- Origem idêntica usa empresa, hash do conteúdo e posição da linha na aba. A versão do mapeamento e o nome do arquivo ficam na trilha de auditoria. Novo nome ou novo mapeamento não torna o mesmo conteúdo uma venda nova. Similaridade entre arquivos diferentes gera conflito revisável, incluindo ocorrências legítimas com os mesmos valores.
- Linhas confirmadas de venda e despesas mensais ficam no histórico legado. Um período com mês e ano conhecidos mantém o dia nulo. Quantidade ou custo ausente ficam pendentes. Zero informado exige validação explícita. Despesa em percentual ou valor fixo gera um único registro após conferência da base. Totais e fórmulas em cache servem para conferência.
- Linhas em revisão, vinculadas a registro já existente ou ignoradas precisam de resultado e proveniência próprios. A situação “operação em andamento” pode apontar para a aquisição real com escopo e versão conferidos. A confirmação de histórico não cria movimento de caixa, estoque, venda operacional ou garantia.
- Lote lógico atômico como primeira opção, com resultado auditável e chave idempotente escopada por empresa. Reenvio equivalente devolve o resultado anterior. Alterar a seleção ou o conteúdo revisto exige nova revisão. Desfazer usa trilha auditável, respeitando dependências e sem exclusão em cascata. Os arquivos originais permanecem com o usuário.

## Evidência mínima para aceite

| Critério | Verificação |
| --- | --- |
| CA-25/26 | Editar e selecionar parte do lote. Conferir vazio, zero confirmado, quantidade ausente e nome numérico com preservação da origem. |
| CA-27/28 | Reimportar conteúdo idêntico com outro nome, reprocessar com outra versão de mapeamento, testar arquivo revisto semelhante e vendas legítimas repetidas. Exercitar concorrência entre duas sessões. |
| CA-29/30 | Mês conhecido sem dia, data de pagamento ou giro. Confirmar uma despesa com base e percentual e conferir via consulta que caixa, estoque e vendas operacionais não mudaram. |
| CA-33 | Induzir falha parcial antes do commit, perda da resposta depois do commit e novo envio. Conferir atomicidade, manutenção da chave, consulta de resultado e escopo por empresa. |
| Segurança e reversão | Testar duas empresas, acesso revogado, vínculos cruzados, reversão com e sem dependências e ausência de conteúdo sensível nos logs. Usar somente fixtures sintéticas. |

As decisões sobre consolidação, conciliação com saldos reais e data de corte ficam para MIG-03. Resultado legado e resultado operacional devem manter origem e cobertura próprias.
