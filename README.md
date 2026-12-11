# Hardware Manager

Gestão da revenda de hardware, da compra de um PC, kit ou lote à saída de cada peça e à apuração do resultado da operação.

**Status — início da fundação.** FND-01 autorizada para preparação local e interface responsiva mínima. Cássio confirmou o formato de acesso, a apuração mensal de vendas, parte das regras de troca e a direção visual. O documento mestre v0.3.1 e as decisões pendentes continuam como referência.

## Escopo do MVP

| Área | Entrega prevista |
|---|---|
| Aquisições e estoque | Origem de cada unidade, alocação de custos, avarias, manutenção, testes, preços e alertas |
| Negociações e financeiro | Reservas e sinais, vendas à vista e a prazo, trocas encadeadas, recebíveis, caixa e reversões auditáveis |
| Inteligência comercial | Lucro mensal, recordes, faturamento, margens, ROI, giro, rankings de produtos e lotes, recuperação de capital e evolução patrimonial |
| Migração e exportação | Importação seletiva de XLSX e CSV, histórico mensal, posição inicial conciliada, fotografias patrimoniais opcionais e exportação |
| Experiência e acesso | Interface em português para PC e celular, sessão privada, sincronização e detalhamento dos cálculos |

Garantias básicas e fotos privadas têm prioridade pendente de validação. A entrega inicial tem foco gerencial. O documento mestre define os limites do MVP e as evoluções posteriores.

## Documentação

| Documento | Conteúdo |
|---|---|
| [Documento mestre](DOCUMENTO_MESTRE.md) | Requisitos oficiais, critérios de aceitação e decisões pendentes |
| [Arquitetura proposta](docs/ARQUITETURA.md) | Viabilidade, desenho relacional, invariantes e riscos |
| [Decisões](docs/DECISOES.md) | Propostas para aprovação, responsáveis e momento da decisão |
| [Backlog](docs/BACKLOG.md) | Tarefas, dependências, aceites e evidências esperadas |
| [Revisões](docs/REVISOES.md) | Pareceres, verificações e checkpoints |
| [Guia de operação](docs/GUIA_OPERACAO.md) | Preparação da migração, conciliação, uso e recuperação |
| [Contribuição](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) | Fluxo de trabalho, revisão e histórico por marco |

## Roadmap

1. Aprovar as decisões de arquitetura e do núcleo financeiro.
2. Montar ambiente local reproduzível, autenticação privada e fundação responsiva.
3. Entregar aquisições, estoque, inspeções e manutenção.
4. Entregar reservas, vendas, trocas, recebimentos, despesas e reversões.
5. Entregar relatórios, alertas e migração de dados com reconciliação.
6. Validar o fluxo integrado, sincronização PC/celular e restauração em ambiente separado.

Cássio decide as regras de produto e autoriza a integração. O Antigravity implementa e corrige. O Codex planeja, acompanha o Git, revisa e verifica a entrega de forma independente.

## Execução local em Windows

A fundação web roda localmente com React, TypeScript (modo estrito), Vite e Tailwind CSS, sem conta externa, chaves privadas ou dados reais.

### Pré-requisitos e versões verificadas

- **Node.js**: `^22.13.0 || ^24.0.0 || >=26.0.0` (recomendado usar uma linha LTS suportada ou a versão verificada neste ambiente: **Node.js `26.13.1`**)
- **npm**: `>=10.0.0` (verificado com **npm `11.20.0`**)
- **Sistema verificado**: Windows com PowerShell

### Configuração opcional de ambiente

A aplicação funciona diretamente sem arquivo `.env`. Caso queira ajustar rótulos públicos locais, copie [`.env.example`](.env.example) para `.env`:

```powershell
Copy-Item .env.example .env
```

Variáveis efetivamente lidas pela interface (todas opcionais e públicas):

| Variável | Padrão | Finalidade |
|---|---|---|
| `VITE_APP_NAME` | `Hardware Manager` | Nome exibido na barra lateral, cabeçalho e título principal |
| `VITE_APP_ENV` | `local` | Rótulo do ambiente exibido no cabeçalho da fundação |

> Nunca armazene segredos, credenciais ou dados reais em variáveis `VITE_*` ou em arquivos rastreados pelo Git.

### Instalar, executar, verificar e compilar

No PowerShell, na raiz do repositório:

```powershell
# 1. Instalar dependências de forma reproduzível a partir do package-lock.json
npm ci

# 2. Iniciar o servidor local de desenvolvimento
npm run dev
```

Por padrão, o Vite abre a aplicação em `http://localhost:5173`.

Comandos de verificação e compilação (todos executam sem credenciais e em modo não interativo):

```powershell
# Análise estática (ESLint)
npm run lint

# Checagem estrita de tipos (TypeScript)
npm run typecheck

# Testes automatizados de comportamento da interface (Vitest + Testing Library)
npm test

# Compilação de produção (saída em dist/)
npm run build

# Pré-visualização local da compilação gerada em dist/
npm run preview
```

### Preferências locais

Nesta etapa (FND-01), a aplicação grava apenas a preferência de tema (`Sistema`, `Claro` ou `Escuro`) na chave `hm.themePreference` do `localStorage`. Se o armazenamento local do navegador estiver bloqueado ou indisponível, o controle de tema permanece utilizável durante a sessão e exibe um aviso de atenção.
