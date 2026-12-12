# MIG-05 · Ensaio privado de migração

Use este roteiro para produzir a evidência de CA-35 e preparar a transição para a operação. O ensaio do acervo original depende da autorização de Cássio e acontece em uma empresa de teste isolada. A primeira passagem termina com a prévia e um relatório de conferência.

## Preparação

- Registre a versão do aplicativo, a data da conferência, o fuso da empresa de teste e quem participou.
- Guarde o acervo original em local privado. Use cópias de trabalho e confira que os originais mantêm o mesmo SHA-256 ao final. Registre nomes, hashes e detalhes sensíveis apenas no relatório privado.
- Combine com Cássio quais abas representam histórico de vendas, despesas, estoque inicial e registros ainda em andamento. Separe o modelo vazio e eventuais fotografias patrimoniais.
- Para efetivação posterior, confirme com Cássio a data de corte, o inventário contado por unidade e os saldos reais de caixa, a receber e a pagar. Registre o que continua desconhecido.

## Conferência na prévia

1. Em **Importar planilhas**, selecione os XLSX ou CSV das cópias de trabalho. Revise arquivos rejeitados, abas reconhecidas, delimitadores, mapeamento de colunas e competência.
2. Compare a prévia com o diagnóstico de CA-35. As referências são **72 linhas candidatas**, **9 incompletas** e **um modelo vazio**. Se houver diferença, registre a aba, o número da linha e o motivo. Separe linhas de controle, subtotais e observações de registros de vendas.
3. Compare os totais por competência e aba, preservando centavos, quantidade ausente, custo desconhecido, zero confirmado e granularidade mensal. Confirme despesas de registro único, fórmulas aceitas apenas pela política existente e divergências em totais de origem.
4. Use **Baixar relatório da prévia (JSON)** com a seleção que deseja conferir. Guarde o arquivo junto à evidência privada. Ele identifica arquivos, abas, linhas e pendências, e separa as abas ignoradas das que falharam. Os subtotais em centavos são texto decimal. Use `knownRows` e `totalRows` para conferir a cobertura de cada subtotal. Valor ausente aparece como `null`, e zero calculado aparece como `"0"`.
5. Abra **Revisão e confirmação**. Examine a origem idêntica, os candidatos semelhantes e a seleção final proposta. Compare o efeito previsto com o resumo do lote. A conferência privada encerra esta passagem antes de confirmar.
6. Abra **Abertura (prévia)**. Separe estoque físico conferido, vínculos com unidades existentes e pendências. Revise cada saldo e a sobreposição entre histórico e operações. Uma competência atravessada pelo corte fica fora do consolidado enquanto sua regra o exigir.

## Evidência de aceite

| Verificação | Evidência esperada |
| --- | --- |
| CA-35 | Contagem por aba de candidatas, incompletas e excluídas, identificação do modelo vazio e justificativa de divergências. |
| Proveniência | Registro de arquivo, aba e linha que permite voltar à origem no ambiente privado. |
| Conferência monetária | Receita, custo e despesas por competência, diferença para os totais de origem e motivo de cada diferença relevante. |
| Efeito da prévia | Contagens operacionais antes e depois iguais. Confirmação de histórico ou abertura ocorre em passagem própria com decisão registrada. |
| Encaminhamento | Lista de linhas que podem seguir, precisam de correção ou ficam em revisão. Anote decisões de corte, sobreposição e saldos ainda abertas. |

Compartilhe no registro público apenas o estado do aceite e contagens agregadas autorizadas. O relatório de divergências, os arquivos e as evidências identificáveis permanecem privados. Depois da revisão, atualize o [Guia de operação](../GUIA_OPERACAO.md) com o procedimento confirmado.

## Ensaio sintético da prévia

O modo `node scripts/verify-mig01-app-supabase-e2e.mjs --mig05-rehearsal` roda com Chromium e um Supabase de teste descartável. O script gera as planilhas, usa o assistente real e compara a tela e o JSON baixado com os valores esperados em centavos, por aba.

Na execução de referência, o assistente leu 10 planilhas mensais e identificou um modelo vazio. Das 72 candidatas, 9 tinham campos básicos ausentes. A prévia marcou 56 linhas como prontas e 16 como pendentes, incluindo zeros e outros campos a revisar. O teste conferiu as 40 despesas fora das candidatas, os totais e a proveniência por linha. Entre a seleção dos arquivos e a prévia houve zero chamadas ao Supabase. As contagens operacionais e os hashes dos 11 arquivos ficaram iguais.

O JSON baixado incluiu as 10 abas preparadas e o modelo vazio como aba ignorada. A prova comparou a seleção, os centavos, as despesas e as origens com o manifesto sintético. A auditoria permaneceu ativa durante o download e registrou zero chamadas ao backend.

Esse ensaio prepara a conferência do acervo real, que segue pendente.
