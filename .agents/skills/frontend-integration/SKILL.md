---
name: frontend-integration
description: Integra telas React do Hardware Manager aos contratos do Antigravity quando uma tarefa envolve serviços, autenticação, catálogo de estados ou gravação.
---

Leia o contrato e os testes da tarefa, os tipos e o serviço afetado. Use a integração Supabase existente. Mudança em cálculo, schema, política de acesso, semântica de erro ou contrato deve ser coordenada com Codex e Antigravity.

- Escopo de empresa vem da sessão, inclusive na leitura. Trate acesso encerrado e respostas atrasadas após troca de empresa. Preserve valores ausentes, centavos, datas de negócio e fuso no formato contratado.
- Em revisão/confirmação, mantenha o snapshot e a versão exibidos. Em erro de rede após envio, retome pela chave original e mostre estado de confirmação pendente, preservando o mecanismo existente de reconciliação. Separe falha definitiva de gravação sem resposta.
- Trate início, carregamento, vazio, erro recuperável, conflito e sucesso. Use fixtures sintéticas só em testes, com tipos iguais aos da aplicação. Identifique arquivos compartilhados e combine sua edição antes de integrar.
