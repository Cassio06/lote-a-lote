# MIG-01 · Preparação de planilhas

O importador deve ler arquivos XLSX e CSV no navegador, detectar ou permitir mapear o layout e apresentar uma prévia selecionável. Use a [RF-10 do documento mestre](../../DOCUMENTO_MESTRE.md) e os critérios CA-24/25/26/30/34. A preparação é local em memória, com planilhas sintéticas na validação. A efetivação, a conciliação e o ensaio com arquivos reais seguem MIG-02/03/05.

## Retomada e responsabilidades

1. Antigravity preserva o rascunho de `feat/mig-01` sobre `577442a`, incluindo arquivos não rastreados, e registra sua procedência. Faz um checkpoint de trabalho dos arquivos da preparação e suas dependências, com separação das alterações antigas do shell. A base da implementação deve ser um SHA aceito da linha de trabalho atual. Reaplique apenas o núcleo em uma branch de trabalho, preservando o histórico do rascunho. Adapte o shell ao App dessa base quando integrar.
2. Antigravity publica tipos e contrato do parser antes de alterar a interface. Defina entrada por arquivo, retorno por arquivo/aba/linha, motivos de classificação, avisos, totalizadores e limites documentados. Reaproveite o avanço existente. Revise a necessidade e a versão fixada de `fflate` antes de incorporá-la.
3. Claude ajusta o assistente e os testes de interface na pasta de migração. Permita conferir e selecionar linhas em memória, com linhas que exigem confirmação desmarcadas por padrão. Mostre origem, exclusões e divergências, com busca ou paginação quando necessário. Antigravity integra o shell e executa CI e teste no navegador. Codex revisa o SHA integrado.

## Critérios de aceite

- Selecionar vários arquivos. Isolar o erro de um arquivo dos demais. Exibir estados de leitura e prévia com erros compreensíveis e sem perder a seleção das abas válidas.
- Detectar cabeçalhos e os casos de TOTAL nas linhas 18 e 38. Dar conta de todas as linhas relevantes lidas, inclusive valores depois de um total intermediário e produtos com nome iniciado por “Total”. Distinguir títulos, controles, despesas e registros. Disponibilizar o motivo da exclusão e a cobertura dos totais.
- Preservar nome e valor originais, arquivo, hash, aba e número da linha. Linhas e despesas de arquivos com o mesmo nome devem ter identidade adequada na sessão. Sinalizar conteúdo idêntico sem confundir registros legítimos repetidos.
- Distinguir quantidade/custo ausente e zero, aceitar os formatos pt-BR definidos e destacar ambiguidade de separadores, arredondamento e divergência de totais. Valor ou quantidade fora da faixa retorna aviso por linha, sem derrubar a prévia. Fórmulas inseguras ficam isoladas sem usar o cache, e caches permitidos aparecem somente como valores a conferir.
- Preparar estoque inicial em prévia própria e manter a importação patrimonial como opção futura. Mostrar o período mensal conhecido sem inferir data de venda, entrada ou recebimento. Expor períodos ou valores ausentes em vez de completar com zero.
- Documentar limites de arquivos, entradas descompactadas, folhas, células, memória do lote e encodings. Aceitar CSV com BOM e campos escapados. Recusar arquivos fora do escopo ou inválidos e conteúdo ativo. Permitir XLSX válido com partes de configuração de impressão inertes. Verificar com fixtures sintéticas pequenas.
- No App, provar que selecionar arquivos, revisar valores e selecionar ou remover linhas não altera venda, estoque, caixa ou indicadores. Exercitar teclado, foco, 320/390 px e desktop. Conferir que os arquivos originais e os dados operacionais permanecem intactos.

Mudanças nas regras de vínculo, corte operacional, saldos e gravação pertencem às tarefas seguintes.
