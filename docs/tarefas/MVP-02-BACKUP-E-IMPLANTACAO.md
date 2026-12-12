# MVP-02 · Backup diário próprio e preparação da implantação (D-13)

**Base:** `feat/bi04-fechamento`. **Executor:** Codex `gpt-6.2-sol`, high. **Revisão:** Claude Opus.
**Decisão:** D-13, aprovada em 12/12/2026: Cloudflare Pages, Supabase Free em São Paulo, teto de R$ 0, cópia diária criptografada no R2, 30 dias, RPO de 24 h e RTO de 4 h.

**Nada é ativado nesta tarefa:** sem criar contas, segredos, buckets, projetos ou deploy. Tudo é provado localmente com dados sintéticos.

## A. Backup

1. Script `scripts/backup/` e workflow `.github/workflows/backup-diario.yml`, com `schedule` diário e `workflow_dispatch`, `permissions: contents: read` e `concurrency` sem cancelar uma cópia em andamento. O `schedule` só passa a valer quando o arquivo chegar à `main`. Sem os segredos configurados, o job termina com aviso claro, sem tentar conectar.
2. Dump com `pg_dump -Fc` dos schemas `public` e `internal`, mais as identidades do Auth no formato já provado em `verify-mvp02-restore-auth-rehearsal.mjs` (sem senhas, sessões ou tokens). Use a mesma versão principal do Postgres. O runner do GitHub só tem IPv4: documente o uso do *session pooler* do Supabase e confirme a compatibilidade com `pg_dump`.
3. Criptografia **assimétrica** antes do envio (por exemplo, `age`): o GitHub guarda só a chave pública, e a privada fica com Cássio. Nenhum dump em claro sai do diretório temporário, que é apagado mesmo em falha. Nada de artefatos, e nenhum segredo, URL ou dado em log.
4. Envio ao R2 pela API S3, com nome datado, manifesto (tamanho, SHA-256, versão das migrations e contagens por tabela, sem valores) e verificação após o envio.
5. Retenção de 30 dias: apague só objetos do prefixo próprio, só depois de um envio verificado, e nunca a última cópia válida.
6. Alerta quando o banco passar de 70% de 500 MB: o job avisa e falha de forma visível **depois** de concluir a cópia.
7. Script de restauração para um destino vazio, com recusa se o destino tiver dados, e roteiro de recuperação em até 4 h.

## B. Implantação

1. Configuração do Cloudflare Pages para a SPA: redirecionamento de rotas e cabeçalhos de segurança, com CSP compatível com o Supabase (HTTPS e WSS) e provada no build de produção.
2. `docs/IMPLANTACAO.md`: passo a passo para alguém não técnico, na ordem certa (Supabase, migrations, Auth e URLs autorizadas, cadastro público desligado, proprietário, Pages, R2, segredos, primeira cópia e teste de restauração), com o que conferir em cada passo, como desfazer e onde guardar a chave privada. Só nomes de variáveis, nunca valores.
3. Registre os limites gratuitos que afetam o plano (Supabase, Pages, R2 e minutos do GitHub Actions em repositório privado), com link oficial e data da consulta. Se algum limite impedir o custo zero, relate.

## Provas

- Ensaio local completo: Supabase descartável → dump → criptografia → S3 local descartável → download → decifra → restauração em destino vazio → contagens e digests iguais.
- Casos negativos: segredo ausente, chave errada, arquivo corrompido, falha no envio (retenção não roda), destino com dados e limite de 70%.
- Retenção testada com datas simuladas.
- CSP: o build de produção abre, entra e consulta sem violação no console.
- `npx tsc -b`, `npx eslint .`, `npx vitest run src`, `npm run build` e YAML válido. Limpeza dos recursos criados.
