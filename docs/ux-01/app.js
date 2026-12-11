(function () {
  'use strict';

  const DATA = window.UX01_DATA;

  // Formatadores locais determinísticos (pt-BR / BRL)
  const brlFormatter = new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

  const numFormatter = new Intl.NumberFormat('pt-BR');

  function formatBRL(cents) {
    if (cents === null || cents === undefined || Number.isNaN(cents)) {
      return 'Indisponível';
    }
    return brlFormatter.format(cents / 100);
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function badgeHtml(label, tone = 'neutral', symbol = '') {
    const allowed = ['gain', 'attention', 'action', 'loss', 'neutral'];
    const safeTone = allowed.includes(tone) ? tone : 'neutral';
    const prefix = symbol ? `<span aria-hidden="true">${symbol}</span>` : '';
    return `<span class="hm-badge hm-badge-${safeTone}">${prefix}<span>${escapeHtml(label)}</span></span>`;
  }

  function statusSymbol(tone) {
    if (tone === 'gain') return '✓';
    if (tone === 'attention') return '!';
    if (tone === 'loss') return '×';
    if (tone === 'action') return '●';
    return '○';
  }

  function iconSvg(name, size = 18) {
    const attrs = `viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;
    const paths = {
      dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"></rect><rect x="14" y="3" width="7" height="5" rx="1"></rect><rect x="14" y="12" width="7" height="9" rx="1"></rect><rect x="3" y="16" width="7" height="5" rx="1"></rect>',
      aquisicoes: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"></path><path d="m3.3 7 8.7 5 8.7-5M12 22V12"></path>',
      estoque: '<path d="M3 7h18M3 12h18M3 17h18"></path>',
      vendas: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"></path><path d="M3 6h18M16 10a4 4 0 0 1-8 0"></path>',
      trocas: '<path d="m16 3 4 4-4 4"></path><path d="M20 7H4"></path><path d="m8 21-4-4 4-4"></path><path d="M4 17h16"></path>',
      importar: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line>',
      plus: '<path d="M12 5v14M5 12h14"></path>',
      more: '<circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle><circle cx="5" cy="12" r="1"></circle>',
    };
    return `<svg ${attrs}>${paths[name] || paths.dashboard}</svg>`;
  }

  // Clone inicial dos dados sintéticos (para permitir simulações locais sem tocar em nada real)
  const state = {
    route: 'dashboard',
    routeParam: null,
    themePreference: 'system',
    uiState: 'normal', // normal | empty | loading | error

    acquisitions: JSON.parse(JSON.stringify(DATA.acquisitions)),
    inventory: JSON.parse(JSON.stringify(DATA.inventory)),
    reservations: JSON.parse(JSON.stringify(DATA.reservations)),
    sales: JSON.parse(JSON.stringify(DATA.sales)),
    trades: JSON.parse(JSON.stringify(DATA.trades)),
    importRows: JSON.parse(JSON.stringify(DATA.importSample.rows)),
    patrimonySnapshots: JSON.parse(JSON.stringify(DATA.importSample.patrimonySnapshots)),
    importBatches: JSON.parse(JSON.stringify(DATA.importSample.batchHistory)),

    // Dashboard state
    dashTab: 'geral', // geral | rankings | aquisicoes | patrimonio
    dashPeriod: 'dez-2026',
    dashSource: 'app', // app | legado | consolidado
    dashCategory: 'Todas',
    rankingMetric: 'volume', // volume | giro | lucro_total | lucro_unitario | margem | roi | sell_through | menor
    rankingMinSample: true,
    showPersonalAssets: false,

    // Aquisições filters & wizard
    acqFilterCost: 'todos',
    acqWizard: {
      step: 1,
      type: 'PC completo',
      title: 'PC Gamer RTX 4060 — Exemplo de cadastro',
      date: '2026-12-11',
      seller: 'Vendedor Exemplo E',
      costMode: 'conhecido', // conhecido | desconhecido | pendente
      contractedReais: '3200,00',
      entryExpenseReais: '100,00',
      paymentMode: 'parcial', // vista | parcial | prazo
      paidNowReais: '2000,00',
      cashDate: '2026-12-11',
      allocationMode: 'proporcional', // manual | proporcional | pendente
      components: [
        { name: 'GPU RTX 4060 8GB', category: 'GPU', condition: 'Seminovo', status: 'Disponível', weight: 1600, manualCents: 170000, defect: '' },
        { name: 'Processador Ryzen 5 5600', category: 'CPU', condition: 'Usado', status: 'Disponível', weight: 650, manualCents: 70000, defect: '' },
        { name: 'Placa-mãe B550M + 16GB RAM', category: 'Placa-mãe', condition: 'Usado', status: 'Aguardando avaliação', weight: 850, manualCents: 90000, defect: 'Verificar pasta térmica' },
      ],
    },

    // Estoque filters
    invSearch: '',
    invStatus: 'Todos',
    invCondition: 'Todas',
    invAge: 'Todas',
    invOrigin: 'Todas',
    invCategory: 'Todas',

    // Vendas & Reservas
    salesTab: 'vendas', // vendas | reservas
    saleWizard: {
      step: 1,
      mode: 'venda', // venda | reserva
      fromReservationId: null,
      itemId: 'IT-003',
      customer: 'Comprador Exemplo 6',
      channel: 'WhatsApp / Retirada',
      competenceDate: '2026-12-11',
      expiresDate: '2026-12-16',
      grossReais: '1150,00',
      discountReais: '50,00',
      feesReais: '0,00',
      reusedDepositCents: 0,
      paidNowReais: '600,00',
      cashDate: '2026-12-11',
      paymentMethod: 'PIX',
      receivableDue: '2026-12-20',
    },

    // Trocas
    selectedTradeId: 'TR-2026-02',
    tradeWizard: {
      step: 1,
      preset: 'multipla',
      date: '2026-12-11',
      counterparty: 'Contraparte Exemplo Z',
      delivered: [
        { sku: 'HM-GPU-0006', name: 'GPU RTX 3070 8GB (GPU A)', origin: 'AQ-2026-04', costCents: 130000 },
        { sku: 'HM-PSU-0007', name: 'Fonte 750W Gold (Fonte A)', origin: 'AQ-2026-04', costCents: 20000 },
      ],
      received: [
        { name: 'GPU RTX 4060 Ti 8GB (GPU B)', condition: 'Seminovo', agreedReais: '1600,00' },
        { name: 'Fonte 650W 80+ Bronze (Fonte B)', condition: 'Usado', agreedReais: '200,00' },
      ],
      bootDirection: 'recebida', // recebida | paga | nenhuma
      bootReais: '550,00',
      bootStatus: 'recebida_hoje', // recebida_hoje | pendente
      bootDate: '2026-12-11',
      expensesReais: '0,00',
    },

    // Importação
    importStep: 1,
    importMode: 'vendas', // vendas | estoque | patrimonio
    importSelectedFiles: ['f1', 'f2'],
    importFilter: 'todas', // todas | prontas | alertas | conflitos
    importConfirmedReport: null,
    importSimulatedFailure: false,
  };

  let lastFocusedBeforeModal = null;

  // Helpers de conversão BRL digitado -> centavos inteiros
  function parseReaisToCents(raw) {
    if (raw === null || raw === undefined) return null;
    const cleaned = String(raw).trim().replace(/[R$\s]/g, '');
    if (!cleaned) return null;
    // Aceita "1.500,50" ou "1500.50" ou "1500,50"
    let normalized = cleaned;
    if (cleaned.includes(',')) {
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    }
    const parsed = Number(normalized);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return Math.round(parsed * 100);
  }

  function centsToInput(cents) {
    if (cents === null || cents === undefined) return '';
    return (cents / 100).toFixed(2).replace('.', ',');
  }

  // Alocação proporcional por maior resto (centavos exatos) — ilustrativa (D-04 pendente)
  function allocateLargestRemainder(totalCents, weights) {
    const sum = weights.reduce((acc, w) => acc + Math.max(0, Number(w) || 0), 0);
    if (sum <= 0 || totalCents <= 0) return weights.map(() => 0);
    const exact = weights.map((w, idx) => {
      const raw = (totalCents * Math.max(0, Number(w) || 0)) / sum;
      const floor = Math.floor(raw);
      return { idx, floor, remainder: raw - floor };
    });
    let remaining = totalCents - exact.reduce((acc, item) => acc + item.floor, 0);
    const sorted = [...exact].sort((a, b) => (b.remainder - a.remainder) || (a.idx - b.idx));
    for (let i = 0; i < remaining; i++) {
      sorted[i].floor += 1;
    }
    return exact.map((e) => e.floor);
  }

  // Tema (Sistema / Claro / Escuro)
  function resolveTheme(pref) {
    if (pref === 'light' || pref === 'dark') return pref;
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    return prefersDark ? 'dark' : 'light';
  }

  function applyTheme(pref) {
    state.themePreference = pref;
    const resolved = resolveTheme(pref);
    document.documentElement.setAttribute('data-theme', resolved);
    const meta = document.getElementById('meta-theme-color');
    if (meta) {
      meta.setAttribute('content', resolved === 'dark' ? '#111317' : '#f4f6f9');
    }
    try {
      window.localStorage.setItem('hm-ux01-theme', pref);
    } catch {
      // Armazenamento pode estar bloqueado; mantém preferência na sessão atual.
    }
    document.querySelectorAll('[data-theme-select]').forEach((el) => {
      if (el.value !== pref) el.value = pref;
    });
  }

  function initTheme() {
    let saved = 'system';
    try {
      const raw = window.localStorage.getItem('hm-ux01-theme');
      if (raw === 'system' || raw === 'light' || raw === 'dark') saved = raw;
    } catch {
      saved = 'system';
    }
    applyTheme(saved);
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) {
        mq.addEventListener('change', () => {
          if (state.themePreference === 'system') applyTheme('system');
        });
      }
    }
  }

  // Toast acessível (limita a 2 avisos simultâneos para não empilhar sobre a tela)
  function showToast(message) {
    const region = document.getElementById('toast-region');
    if (!region) return;
    while (region.children.length >= 2) {
      region.firstElementChild.remove();
    }
    const item = document.createElement('div');
    item.className = 'hm-toast';
    item.textContent = message;
    region.appendChild(item);
    window.setTimeout(() => {
      item.remove();
    }, 4500);
  }

  // Modal acessível
  function openModal({ title, subtitle = '', bodyHtml, footerHtml = '' }) {
    lastFocusedBeforeModal = document.activeElement;
    const backdrop = document.getElementById('modal-backdrop');
    const dialog = document.getElementById('modal-dialog');
    document.getElementById('modal-title').textContent = title;
    const subEl = document.getElementById('modal-subtitle');
    subEl.textContent = subtitle;
    subEl.hidden = !subtitle;
    document.getElementById('modal-body').innerHTML = bodyHtml;
    document.getElementById('modal-footer').innerHTML = footerHtml;
    backdrop.hidden = false;
    dialog.focus();
  }

  function closeModal() {
    const backdrop = document.getElementById('modal-backdrop');
    if (backdrop.hidden) return;
    backdrop.hidden = true;
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
      lastFocusedBeforeModal.focus();
    }
  }

  function openFutureStageNotice(featureName, stageId, explanation) {
    openModal({
      title: featureName,
      subtitle: `Recurso planejado para a etapa ${stageId}`,
      bodyHtml: `
        <div class="hm-callout hm-callout-action">
          <div class="hm-callout-title">Fora da simulação funcional de UX-01</div>
          <p>${escapeHtml(explanation)}</p>
        </div>
        <p class="hm-page-desc">Este protótipo existe para validar o desenho, os rótulos e a navegação antes do desenvolvimento em banco e backend.</p>
      `,
      footerHtml: `<button type="button" class="hm-btn hm-btn-primary" data-close-modal>Entendi</button>`,
    });
  }

  function openNewOperationModal() {
    openModal({
      title: 'Nova operação',
      subtitle: 'Escolha o fluxo para abrir no protótipo',
      bodyHtml: `
        <div class="hm-op-grid">
          <button type="button" class="hm-op-btn" data-nav-close="aquisicao-nova">
            <strong>Nova aquisição</strong>
            <span>PC completo, kit, lote ou peça avulsa com alocação de custo</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-sale-mode="venda">
            <strong>Nova venda</strong>
            <span>Saída por competência, taxas, pagamento e recebível separados</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-sale-mode="reserva">
            <strong>Nova reserva com sinal</strong>
            <span>Bloqueia o item e registra sinal no caixa sem reconhecer lucro</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-close="troca-nova">
            <strong>Nova troca</strong>
            <span>Troca 1:1 ou múltipla (GPU + fonte) com volta e rastreio de origem</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-close="importar">
            <strong>Importar planilha XLSX/CSV</strong>
            <span>Mapeamento, prévia editável, conflitos e confirmação seletiva</span>
          </button>
        </div>
      `,
      footerHtml: `<button type="button" class="hm-btn hm-btn-subtle" data-close-modal>Fechar</button>`,
    });
  }

  function openMobileMoreModal() {
    openModal({
      title: 'Mais seções e preferências',
      subtitle: 'Todas as jornadas também ficam disponíveis no celular',
      bodyHtml: `
        <div class="hm-op-grid">
          <button type="button" class="hm-op-btn" data-nav-close="aquisicoes">
            <strong>Aquisições e lotes</strong>
            <span>Lista de compras, alocação pendente e detalhe do lote</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-close="trocas">
            <strong>Trocas e linhagem</strong>
            <span>Troca 1:1, troca múltipla (D-07) e rastreio até revenda</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-close="importar">
            <strong>Importar dados (XLSX/CSV)</strong>
            <span>Assistente de migração e patrimônio histórico opcional</span>
          </button>
          <button type="button" class="hm-op-btn" data-open-decisions-from-modal>
            <strong>Decisões em aberto</strong>
            <span>Mapa de D-04, D-05, D-06, D-07, D-14, D-19 e D-22</span>
          </button>
        </div>
        <hr class="hm-divider">
        <div class="hm-form-grid">
          <div class="hm-field">
            <label class="hm-label" for="modal-theme-select">Tema visual</label>
            <select id="modal-theme-select" class="hm-select" data-theme-select>
              <option value="system" ${state.themePreference === 'system' ? 'selected' : ''}>Sistema (aparelho)</option>
              <option value="light" ${state.themePreference === 'light' ? 'selected' : ''}>Claro</option>
              <option value="dark" ${state.themePreference === 'dark' ? 'selected' : ''}>Escuro (grafite)</option>
            </select>
          </div>
          <div class="hm-field">
            <label class="hm-label" for="modal-state-select">Simular estado da tela</label>
            <select id="modal-state-select" class="hm-select" data-ui-state-select>
              <option value="normal" ${state.uiState === 'normal' ? 'selected' : ''}>Normal (exemplos)</option>
              <option value="empty" ${state.uiState === 'empty' ? 'selected' : ''}>Estado vazio</option>
              <option value="loading" ${state.uiState === 'loading' ? 'selected' : ''}>Carregando…</option>
              <option value="error" ${state.uiState === 'error' ? 'selected' : ''}>Erro recuperável</option>
            </select>
          </div>
        </div>
      `,
      footerHtml: `<button type="button" class="hm-btn hm-btn-subtle" data-close-modal>Fechar</button>`,
    });
  }

  function openDecisionsModal() {
    const itemsHtml = DATA.pendingDecisions
      .map(
        (d) => `
        <div class="hm-panel-subtle">
          <div class="hm-record-head">
            <strong class="hm-record-title">${escapeHtml(d.id)} · ${escapeHtml(d.title)}</strong>
            ${badgeHtml(d.impact, 'attention', '!')}
          </div>
          <p class="hm-hint" style="margin-top:0.35rem;color:var(--hm-text-secondary)">${escapeHtml(d.detail)}</p>
        </div>
      `
      )
      .join('');
    openModal({
      title: 'Decisões em aberto que impactam as jornadas',
      subtitle: 'Nenhuma regra financeira entra em vigor por aparecer neste protótipo.',
      bodyHtml: `
        <div class="hm-callout hm-callout-attention">
          <div class="hm-callout-title">Validação de UX-01 antes de EST-01</div>
          <p>As marcações de decisão nas telas servem para Cássio confirmar o fluxo e aprovar as regras pendentes antes da implementação no banco e no domínio.</p>
        </div>
        ${itemsHtml}
      `,
      footerHtml: `<button type="button" class="hm-btn hm-btn-primary" data-close-modal>Fechar</button>`,
    });
  }

  // Navegação e hash URL
  function navigate(route, param = null, pushHash = true) {
    state.route = route;
    state.routeParam = param;
    if (pushHash) {
      const targetHash = param ? `#${route}/${encodeURIComponent(param)}` : `#${route}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }
    renderApp();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function syncRouteFromHash(forceRender = false) {
    const raw = (window.location.hash || '#dashboard').replace(/^#/, '');
    const [routePart, paramPart] = raw.split('/');
    const valid = [
      'dashboard',
      'aquisicoes',
      'aquisicao-nova',
      'aquisicao-detalhe',
      'estoque',
      'item-detalhe',
      'vendas',
      'venda-nova',
      'trocas',
      'troca-nova',
      'importar',
    ];
    const nextRoute = valid.includes(routePart) ? routePart : 'dashboard';
    const nextParam = valid.includes(routePart) && paramPart ? decodeURIComponent(paramPart) : null;
    if (!forceRender && state.route === nextRoute && state.routeParam === nextParam) {
      return;
    }
    state.route = nextRoute;
    state.routeParam = nextParam;
    renderApp();
  }

  function isNavSectionActive(navId) {
    if (navId === 'aquisicoes') {
      return ['aquisicoes', 'aquisicao-nova', 'aquisicao-detalhe'].includes(state.route);
    }
    if (navId === 'estoque') {
      return ['estoque', 'item-detalhe'].includes(state.route);
    }
    if (navId === 'vendas') {
      return ['vendas', 'venda-nova'].includes(state.route);
    }
    if (navId === 'trocas') {
      return ['trocas', 'troca-nova'].includes(state.route);
    }
    return state.route === navId;
  }

  function renderNavigation() {
    const groups = [
      {
        label: 'Visão geral',
        items: [{ id: 'dashboard', label: 'Dashboard', icon: 'dashboard' }],
      },
      {
        label: 'Operações',
        items: [
          { id: 'aquisicoes', label: 'Aquisições', icon: 'aquisicoes' },
          { id: 'vendas', label: 'Vendas e reservas', icon: 'vendas' },
          { id: 'trocas', label: 'Trocas', icon: 'trocas' },
        ],
      },
      {
        label: 'Acervo e migração',
        items: [
          { id: 'estoque', label: 'Estoque', icon: 'estoque' },
          { id: 'importar', label: 'Importar dados', icon: 'importar' },
        ],
      },
    ];

    const sidebarNav = document.getElementById('sidebar-nav');
    sidebarNav.innerHTML = groups
      .map(
        (g) => `
        <div>
          <p class="hm-nav-group-label">${escapeHtml(g.label)}</p>
          <div class="hm-nav-list">
            ${g.items
              .map((item) => {
                const active = isNavSectionActive(item.id);
                return `
                  <button
                    type="button"
                    class="hm-nav-btn"
                    data-nav="${item.id}"
                    ${active ? 'aria-current="page"' : ''}
                  >
                    ${iconSvg(item.icon, 18)}
                    <span>${escapeHtml(item.label)}</span>
                  </button>
                `;
              })
              .join('')}
          </div>
        </div>
      `
      )
      .join('');

    const bottomNav = document.getElementById('bottom-nav');
    const mobileActiveMore = ['aquisicoes', 'aquisicao-nova', 'aquisicao-detalhe', 'trocas', 'troca-nova', 'importar'].includes(
      state.route
    );
    bottomNav.innerHTML = `
      <div class="hm-bottom-nav-grid">
        <button type="button" class="hm-bnav-btn" data-nav="dashboard" ${isNavSectionActive('dashboard') ? 'aria-current="page"' : ''}>
          ${iconSvg('dashboard', 20)}
          <span>Painel</span>
        </button>
        <button type="button" class="hm-bnav-btn" data-nav="estoque" ${isNavSectionActive('estoque') ? 'aria-current="page"' : ''}>
          ${iconSvg('estoque', 20)}
          <span>Estoque</span>
        </button>
        <button type="button" class="hm-bnav-btn hm-bnav-btn-cta" data-open-new-op aria-label="Nova operação">
          ${iconSvg('plus', 20)}
          <span>Nova</span>
        </button>
        <button type="button" class="hm-bnav-btn" data-nav="vendas" ${isNavSectionActive('vendas') ? 'aria-current="page"' : ''}>
          ${iconSvg('vendas', 20)}
          <span>Negócios</span>
        </button>
        <button type="button" class="hm-bnav-btn" data-open-more ${mobileActiveMore ? 'aria-current="page"' : ''}>
          ${iconSvg('more', 20)}
          <span>Mais</span>
        </button>
      </div>
    `;

    // Atualiza título e subtítulo do cabeçalho
    const metaByRoute = {
      dashboard: ['Dashboard e inteligência comercial', 'Indicadores ilustrativos · lucro, caixa, rankings e aquisições'],
      aquisicoes: ['Aquisições e lotes', 'Compras de PC, kit, lote e avulso com alocação de custos'],
      'aquisicao-nova': ['Nova aquisição', 'Cadastro guiado em 3 etapas com revisão antes de confirmar'],
      'aquisicao-detalhe': ['Detalhe da aquisição', 'Recuperação de caixa, lucro realizado, itens e histórico'],
      estoque: ['Estoque', 'Busca, filtros, status textuais, origem e histórico por unidade'],
      'item-detalhe': ['Detalhe do item', 'Origem, custos, inspeção, manutenção e histórico de preços'],
      vendas: ['Vendas e reservas', 'Competência, caixa, recebíveis e sinais separados'],
      'venda-nova': ['Nova venda ou reserva', 'Revisão de valores, pagamento efetivo e recebível'],
      trocas: ['Trocas e rastreabilidade', 'Troca 1:1 confirmada e troca múltipla (D-07 pendente)'],
      'troca-nova': ['Nova troca', 'Entregues, recebidos, volta e conferência atômica'],
      importar: ['Importar dados (XLSX/CSV)', 'Preparação segura, prévia editável e confirmação seletiva'],
    };
    const [title, sub] = metaByRoute[state.route] || metaByRoute.dashboard;
    document.getElementById('topbar-title').textContent = title;
    document.getElementById('topbar-subtitle').textContent = sub;

    const demoPill = document.getElementById('demo-pill');
    if (demoPill) {
      if (state.uiState === 'normal') {
        demoPill.textContent = 'Protótipo · Exemplos';
      } else if (state.uiState === 'empty') {
        demoPill.textContent = 'Simulação: Vazio';
      } else if (state.uiState === 'loading') {
        demoPill.textContent = 'Simulação: Carregando';
      } else {
        demoPill.textContent = 'Simulação: Erro';
      }
    }

    document.querySelectorAll('[data-ui-state-select]').forEach((el) => {
      if (el.value !== state.uiState) el.value = state.uiState;
    });
  }

  // Estados simulados críticos: Vazio / Carregando / Erro com recuperação explícita
  function renderSimulatedState(screenTitle, primaryActionLabel, primaryActionRoute) {
    if (state.uiState === 'loading') {
      return `
        <div class="hm-container" aria-busy="true" aria-live="polite">
          <div class="hm-page-head">
            <div>
              <h1 class="hm-page-title">${escapeHtml(screenTitle)}</h1>
              <p class="hm-page-desc">Carregando dados da empresa…</p>
            </div>
            <button type="button" class="hm-btn hm-btn-subtle" data-reset-ui-state>Voltar ao estado normal</button>
          </div>
          <div class="hm-kpi-grid">
            ${[1, 2, 3, 4]
              .map(
                () => `
              <div class="hm-kpi-card">
                <div class="hm-skeleton-line" style="width:55%"></div>
                <div class="hm-skeleton-line" style="width:80%;height:26px;margin-top:0.35rem"></div>
                <div class="hm-skeleton-line" style="width:70%;margin-top:0.25rem"></div>
              </div>
            `
              )
              .join('')}
          </div>
          <div class="hm-panel">
            <div class="hm-skeleton-line" style="width:35%;height:18px"></div>
            <div class="hm-skeleton-line" style="width:100%;margin-top:0.85rem"></div>
            <div class="hm-skeleton-line" style="width:92%;margin-top:0.6rem"></div>
            <div class="hm-skeleton-line" style="width:84%;margin-top:0.6rem"></div>
          </div>
        </div>
      `;
    }

    if (state.uiState === 'empty') {
      return `
        <div class="hm-container">
          <div class="hm-page-head">
            <div>
              <h1 class="hm-page-title">${escapeHtml(screenTitle)}</h1>
              <p class="hm-page-desc">Demonstração do estado vazio com ação clara para iniciar a operação.</p>
            </div>
            <button type="button" class="hm-btn hm-btn-subtle" data-reset-ui-state>Voltar aos exemplos</button>
          </div>
          <section class="hm-state-box" aria-labelledby="titulo-vazio">
            ${badgeHtml('Nenhum registro encontrado', 'neutral', '○')}
            <h2 id="titulo-vazio" class="hm-section-title">Ainda não há dados registrados em ${escapeHtml(screenTitle.toLowerCase())}</h2>
            <p class="hm-page-desc">Comece registrando uma operação nova ou importe o histórico de planilhas XLSX/CSV para consultar indicadores e rastreabilidade.</p>
            <div class="hm-actions-row">
              <button type="button" class="hm-btn hm-btn-primary" data-nav-recover="${escapeHtml(primaryActionRoute)}">${escapeHtml(primaryActionLabel)}</button>
              <button type="button" class="hm-btn hm-btn-subtle" data-nav-recover="importar">Importar planilha</button>
              <button type="button" class="hm-btn hm-btn-ghost" data-reset-ui-state>Restaurar dados de exemplo</button>
            </div>
          </section>
        </div>
      `;
    }

    if (state.uiState === 'error') {
      return `
        <div class="hm-container">
          <div class="hm-page-head">
            <div>
              <h1 class="hm-page-title">${escapeHtml(screenTitle)}</h1>
              <p class="hm-page-desc">Demonstração de falha de conexão com recuperação explícita e preservação de entradas.</p>
            </div>
          </div>
          <section class="hm-state-box" role="alert" aria-labelledby="titulo-erro">
            ${badgeHtml('Falha de comunicação', 'loss', '×')}
            <h2 id="titulo-erro" class="hm-section-title">Não foi possível carregar ${escapeHtml(screenTitle.toLowerCase())}</h2>
            <p class="hm-page-desc">A consulta expirou antes de receber resposta do servidor. Nenhum dado local foi perdido e nenhuma operação financeira foi gravada parcialmente.</p>
            <div class="hm-actions-row">
              <button type="button" class="hm-btn hm-btn-primary" data-retry-recovery>Tentar novamente</button>
              <button type="button" class="hm-btn hm-btn-subtle" data-open-decisions>Ver regras de segurança</button>
            </div>
          </section>
        </div>
      `;
    }

    return null;
  }

  // =========================================================================
  // JORNADA 5 · DASHBOARD E INTELIGÊNCIA COMERCIAL
  // =========================================================================
  function renderDashboard() {
    const simulated = renderSimulatedState('Dashboard e inteligência comercial', 'Registrar primeira aquisição', 'aquisicao-nova');
    if (simulated) return simulated;

    const src = DATA.dashboard.sources[state.dashSource] || DATA.dashboard.sources.app;

    const tabsHtml = `
      <div class="hm-tabs" role="tablist" aria-label="Visões do dashboard">
        <button type="button" role="tab" class="hm-tab" data-dash-tab="geral" aria-selected="${state.dashTab === 'geral'}">Visão geral</button>
        <button type="button" role="tab" class="hm-tab" data-dash-tab="rankings" aria-selected="${state.dashTab === 'rankings'}">Rankings de produtos</button>
        <button type="button" role="tab" class="hm-tab" data-dash-tab="aquisicoes" aria-selected="${state.dashTab === 'aquisicoes'}">Desempenho de aquisições</button>
        <button type="button" role="tab" class="hm-tab" data-dash-tab="patrimonio" aria-selected="${state.dashTab === 'patrimonio'}">Evolução patrimonial</button>
      </div>
    `;

    const filtersHtml = `
      <section class="hm-panel" aria-label="Filtros do dashboard">
        <div class="hm-filter-bar">
          <div class="hm-field">
            <label class="hm-label" for="dash-period">Período</label>
            <select id="dash-period" class="hm-select" data-dash-filter="period">
              <option value="dez-2026" ${state.dashPeriod === 'dez-2026' ? 'selected' : ''}>Dez/2026 (mês parcial · até 11/12)</option>
              <option value="nov-2026" ${state.dashPeriod === 'nov-2026' ? 'selected' : ''}>Nov/2026 (mês fechado)</option>
              <option value="trimestre" ${state.dashPeriod === 'trimestre' ? 'selected' : ''}>Últimos 3 meses (Out–Dez/2026)</option>
              <option value="personalizado" ${state.dashPeriod === 'personalizado' ? 'selected' : ''}>Intervalo personalizado (Jul–Dez/2026)</option>
            </select>
          </div>
          <div class="hm-field">
            <label class="hm-label" for="dash-source">Origem dos dados</label>
            <select id="dash-source" class="hm-select" data-dash-filter="source">
              <option value="app" ${state.dashSource === 'app' ? 'selected' : ''}>Operações do aplicativo</option>
              <option value="legado" ${state.dashSource === 'legado' ? 'selected' : ''}>Histórico legado (planilhas)</option>
              <option value="consolidado" ${state.dashSource === 'consolidado' ? 'selected' : ''}>Consolidado conciliado</option>
            </select>
          </div>
          <div class="hm-field">
            <label class="hm-label" for="dash-cat">Categoria</label>
            <select id="dash-cat" class="hm-select" data-dash-filter="category">
              ${['Todas', 'GPU', 'CPU', 'Fonte', 'SSD / RAM', 'Placa-mãe']
                .map((c) => `<option value="${c}" ${state.dashCategory === c ? 'selected' : ''}>${c}</option>`)
                .join('')}
            </select>
          </div>
        </div>
        <div class="hm-actions-row" style="margin-top:0.7rem">
          ${badgeHtml(src.label, 'action', '●')}
          <span class="hm-hint">${escapeHtml(src.coverage)}</span>
        </div>
      </section>
    `;

    let tabBody = '';

    if (state.dashTab === 'geral') {
      const effectiveProfitCents =
        state.dashPeriod === 'nov-2026' && state.dashSource !== 'legado' ? 268000 : src.monthProfitCents;
      const effectiveStatus =
        state.dashPeriod === 'nov-2026'
          ? state.dashSource === 'legado'
            ? 'Sem planilha legada em Nov/2026 (corte 01/11)'
            : 'Mês fechado · Nov/2026'
          : src.monthProfitStatus;

      // Alertas de estoque parado derivados do estado atual
      const agedItems = state.inventory.filter((it) => it.physicalInStock && it.ageDays >= 16);
      const maxProfit = Math.max(...DATA.dashboard.monthlySeries.map((m) => m.profitCents || 0), 1);

      tabBody = `
        <section aria-label="Indicadores decisórios">
          <div class="hm-kpi-grid">
            <button type="button" class="hm-kpi-card hm-kpi-card-clickable" data-nav="vendas">
              <div class="hm-kpi-head">
                <span class="hm-kpi-label">Lucro gerencial realizado</span>
                ${badgeHtml(state.dashPeriod === 'nov-2026' ? 'Fechado' : 'Parcial', state.dashPeriod === 'nov-2026' ? 'gain' : 'attention', state.dashPeriod === 'nov-2026' ? '✓' : '!')}
              </div>
              <span class="hm-kpi-value ${effectiveProfitCents !== null ? 'hm-kpi-value-gain' : ''}">${formatBRL(effectiveProfitCents)}</span>
              <span class="hm-kpi-foot">${escapeHtml(effectiveStatus)} · Competência (não é caixa)</span>
              <span class="hm-kpi-foot">Após despesas gerais (D-19): ${formatBRL(src.afterGeneralExpensesCents)}</span>
            </button>

            <button type="button" class="hm-kpi-card hm-kpi-card-clickable" data-dash-tab-jump="aquisicoes">
              <div class="hm-kpi-head">
                <span class="hm-kpi-label">Melhor mês histórico</span>
                ${badgeHtml('Fechados', 'gain', '✓')}
              </div>
              <span class="hm-kpi-value">${formatBRL(src.bestMonthProfitCents)}</span>
              <span class="hm-kpi-foot">${escapeHtml(src.bestMonthLabel)}</span>
              <span class="hm-kpi-foot">${escapeHtml(src.bestMonthNote)}</span>
            </button>

            <button type="button" class="hm-kpi-card hm-kpi-card-clickable" data-dash-tab-jump="rankings">
              <div class="hm-kpi-head">
                <span class="hm-kpi-label">Faturamento, margem e ROI</span>
                ${badgeHtml('Ilustrativo', 'neutral', '○')}
              </div>
              <span class="hm-kpi-value">${formatBRL(src.revenueNetCents)}</span>
              <span class="hm-kpi-foot">Margem ponderada: ${escapeHtml(src.marginPct)}</span>
              <span class="hm-kpi-foot">ROI sobre custo: ${escapeHtml(src.roiPct)}</span>
            </button>

            <button type="button" class="hm-kpi-card hm-kpi-card-clickable" data-nav="estoque">
              <div class="hm-kpi-head">
                <span class="hm-kpi-label">Giro de saída</span>
                ${badgeHtml(src.turnoverText === 'Indisponível' ? 'Sem datas' : 'Amostra real', src.turnoverText === 'Indisponível' ? 'attention' : 'action', src.turnoverText === 'Indisponível' ? '!' : '●')}
              </div>
              <span class="hm-kpi-value">${escapeHtml(src.turnoverText)}</span>
              <span class="hm-kpi-foot">${escapeHtml(src.turnoverSample)}</span>
            </button>
          </div>
        </section>

        <!-- Separação explícita: Lucro vs Caixa, Recebíveis, Sinais e Capital em estoque -->
        <section class="hm-panel" aria-labelledby="sec-caixa-separado">
          <div class="hm-section-head">
            <div>
              <h2 id="sec-caixa-separado" class="hm-section-title">Caixa, recebíveis, sinais e capital em estoque (separados do lucro)</h2>
              <p class="hm-section-meta">Competência das vendas não se mistura com entradas efetivas de caixa nem com sinais devolvíveis.</p>
            </div>
            <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-nav="vendas">Abrir vendas e reservas</button>
          </div>

          <div class="hm-kpi-grid">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Caixa real (datas efetivas)</p>
              <p class="hm-kpi-value hm-num">${formatBRL(src.cashRealCents)}</p>
              <p class="hm-hint">${src.cashRealCents === null ? 'Planilhas legadas não comprovam caixa (RF-10).' : 'Inclui recebimentos e voltas efetivamente pagos.'}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Recebíveis e sinais</p>
              <p class="hm-kpi-value hm-num">${formatBRL(src.receivablesCents)}</p>
              <p class="hm-hint">Sinais de reservas ativas (não é lucro): ${formatBRL(src.depositsCents)} · Obrigações a pagar: ${formatBRL(src.payablesCents)}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Estoque a custo atribuído</p>
              <p class="hm-kpi-value hm-num">${formatBRL(src.stockCostCents)}</p>
              <p class="hm-hint">${src.stockPendingCostCount} itens com custo pendente/desconhecido ficam sinalizados fora da soma.</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Anunciado vs liquidação (referência)</p>
              <p class="hm-kpi-value hm-num">${formatBRL(src.stockEstimatedCents)}</p>
              <p class="hm-hint">Preço anunciado: ${formatBRL(src.stockAnnouncedCents)} · Não é receita nem patrimônio duplicado.</p>
            </div>
          </div>
        </section>

        <!-- Série mensal + Alertas de estoque parado -->
        <div class="hm-two-col">
          <section class="hm-panel" aria-labelledby="sec-evolucao-mensal">
            <div class="hm-section-head">
              <div>
                <h2 id="sec-evolucao-mensal" class="hm-section-title">Histórico mensal de lucro (ilustrativo)</h2>
                <p class="hm-section-meta">Distingue legado, app, mês fechado, mês parcial e lacuna sem registro.</p>
              </div>
            </div>
            <div class="hm-bar-chart" role="list" aria-label="Lucro realizado por mês">
              ${DATA.dashboard.monthlySeries
                .filter((m) => state.dashSource === 'consolidado' || m.origin === state.dashSource)
                .map((m) => {
                  const pct = m.profitCents ? Math.max(8, Math.round((m.profitCents / maxProfit) * 100)) : 0;
                  const fillClass = m.isBest ? 'hm-bar-fill-gain' : m.isPartial ? 'hm-bar-fill-attention' : '';
                  return `
                    <div class="hm-bar-row" role="listitem">
                      <strong>${escapeHtml(m.month)}</strong>
                      <div class="hm-min-w-0">
                        <div class="hm-bar-track" aria-hidden="true">
                          <div class="hm-bar-fill ${fillClass}" style="width:${pct}%"></div>
                        </div>
                        <span class="hm-hint">${escapeHtml(m.state)}</span>
                      </div>
                      <span class="hm-num" style="font-weight:700">${formatBRL(m.profitCents)}</span>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </section>

          <section class="hm-panel" aria-labelledby="sec-alertas-estoque">
            <div class="hm-section-head">
              <div>
                <h2 id="sec-alertas-estoque" class="hm-section-title">Atenção no estoque (faixas D-08)</h2>
                <p class="hm-section-meta">16–30 d Atenção · 31–45 d Parado · 46+ d Crítico</p>
              </div>
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-nav="estoque">Ver estoque</button>
            </div>
            <div class="hm-mobile-cards" style="display:flex">
              ${agedItems
                .slice(0, 4)
                .map((item) => {
                  const tone = item.ageDays >= 46 ? 'loss' : item.ageDays >= 31 ? 'attention' : 'action';
                  return `
                    <div class="hm-panel-subtle">
                      <div class="hm-record-head">
                        <strong class="hm-record-title">${escapeHtml(item.model)}</strong>
                        ${badgeHtml(`${item.ageDays} dias · ${item.ageTier.split(' ')[0]}`, tone, statusSymbol(tone))}
                      </div>
                      <p class="hm-hint" style="margin-top:0.25rem">
                        Situação: ${escapeHtml(item.status)} · Custo: ${formatBRL(item.costCents)} · Estimativa: ${formatBRL(item.estimatedLiquidationCents)}
                      </p>
                      <div class="hm-actions-row" style="margin-top:0.45rem">
                        <button type="button" class="hm-link-btn" data-open-item="${escapeHtml(item.id)}">Abrir detalhe do item</button>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </section>
        </div>

        <section class="hm-panel" aria-labelledby="sec-atalhos-rapidos">
          <div class="hm-section-head">
            <h2 id="sec-atalhos-rapidos" class="hm-section-title">Atalhos operacionais</h2>
            <span class="hm-section-meta">Todos os botões levam a fluxos navegáveis ou indicam etapa futura</span>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-primary" data-nav="aquisicao-nova">Nova aquisição</button>
            <button type="button" class="hm-btn hm-btn-subtle" data-nav-sale-mode="venda">Nova venda</button>
            <button type="button" class="hm-btn hm-btn-subtle" data-nav-sale-mode="reserva">Nova reserva</button>
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="troca-nova">Nova troca</button>
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="importar">Importar planilha</button>
            <button type="button" class="hm-btn hm-btn-ghost" data-future-feature="Exportação CSV de relatórios" data-future-stage="BI-04" data-future-desc="A exportação reconciliada em CSV com os filtros ativos será entregue em BI-04.">Exportar CSV (BI-04)</button>
          </div>
        </section>
      `;
    } else if (state.dashTab === 'rankings') {
      const metricLabels = {
        volume: 'Mais vendidos (volume)',
        giro: 'Giro mais rápido (menor mediana)',
        lucro_total: 'Maior lucro total',
        lucro_unitario: 'Maior lucro médio unitário',
        margem: 'Maior margem ponderada',
        roi: 'Melhor ROI sobre custo',
        sell_through: 'Maior percentual de venda (sell-through)',
        menor: 'Menor desempenho / atenção',
      };

      let list = [...DATA.dashboard.rankings];
      if (state.dashCategory !== 'Todas') {
        list = list.filter((r) => r.category === state.dashCategory);
      }
      if (state.rankingMinSample) {
        list = list.filter((r) => r.unitsSold >= 3);
      }

      const sorters = {
        volume: (a, b) => b.unitsSold - a.unitsSold,
        giro: (a, b) => a.medianDays - b.medianDays,
        lucro_total: (a, b) => b.totalProfitCents - a.totalProfitCents,
        lucro_unitario: (a, b) => b.unitProfitCents - a.unitProfitCents,
        margem: (a, b) => b.marginPct - a.marginPct,
        roi: (a, b) => b.roiPct - a.roiPct,
        sell_through: (a, b) => (b.sellThroughPct ?? -999) - (a.sellThroughPct ?? -999),
        menor: (a, b) => a.totalProfitCents - b.totalProfitCents,
      };
      list.sort(sorters[state.rankingMetric] || sorters.volume);

      tabBody = `
        <div class="hm-callout hm-callout-attention">
          <div class="hm-callout-title">Critérios de ranking e amostra mínima (Decisão D-19 pendente)</div>
          <p>Os números abaixo são exemplos ilustrativos. Trocas e reservas ficam separadas de vendas comerciais. A sugestão inicial de 3 unidades elegíveis como amostra mínima depende da validação de Cássio em D-19.</p>
        </div>

        <section class="hm-panel" aria-labelledby="sec-rankings">
          <div class="hm-section-head">
            <div>
              <h2 id="sec-rankings" class="hm-section-title">Ranking: ${escapeHtml(metricLabels[state.rankingMetric])}</h2>
              <p class="hm-section-meta">Registros elegíveis exibem tamanho da amostra; cliques abrem o estoque filtrado.</p>
            </div>
          </div>

          <div class="hm-filter-bar" style="margin-bottom:0.85rem">
            <div class="hm-field">
              <label class="hm-label" for="ranking-metric">Ordenar por</label>
              <select id="ranking-metric" class="hm-select" data-ranking-metric>
                ${Object.entries(metricLabels)
                  .map(([k, v]) => `<option value="${k}" ${state.rankingMetric === k ? 'selected' : ''}>${escapeHtml(v)}</option>`)
                  .join('')}
              </select>
            </div>
            <label class="hm-check-label">
              <input type="checkbox" data-ranking-min-sample ${state.rankingMinSample ? 'checked' : ''}>
              <span>Aplicar amostra mínima sugerida (≥ 3 unidades · D-19)</span>
            </label>
          </div>

          ${
            list.length === 0
              ? `<div class="hm-panel-subtle"><p>Nenhum grupo atende ao filtro atual de categoria e amostra mínima. Desmarque o limiar ou limpe o filtro de categoria.</p></div>`
              : `
            <div class="hm-desktop-table hm-table-wrap">
              <table class="hm-table">
                <thead>
                  <tr>
                    <th>Grupo / categoria</th>
                    <th class="hm-num">Vendas (amostra)</th>
                    <th class="hm-num">Giro (med./méd.)</th>
                    <th class="hm-num">Lucro total</th>
                    <th class="hm-num">Lucro unitário</th>
                    <th class="hm-num">Margem / ROI</th>
                    <th>Sell-through</th>
                    <th>Origem</th>
                  </tr>
                </thead>
                <tbody>
                  ${list
                    .map(
                      (r) => `
                    <tr>
                      <td>
                        <strong>${escapeHtml(r.group)}</strong>
                        <div class="hm-hint">
                          ${r.sampleOk ? '' : 'Amostra pequena · '}${r.tradesExcluded > 0 ? `${r.tradesExcluded} saída(s) em troca separada(s)` : 'Sem trocas misturadas'}
                        </div>
                      </td>
                      <td class="hm-num">${r.unitsSold} un.</td>
                      <td class="hm-num">${state.dashSource === 'legado' ? 'Indisponível' : `${r.medianDays}d / ${r.avgDays}d`}</td>
                      <td class="hm-num" style="color:${r.totalProfitCents < 0 ? 'var(--hm-loss)' : 'var(--hm-gain)'};font-weight:700">${formatBRL(r.totalProfitCents)}</td>
                      <td class="hm-num">${formatBRL(r.unitProfitCents)}</td>
                      <td class="hm-num">${r.marginPct.toFixed(1).replace('.', ',')}% · ${r.roiPct.toFixed(1).replace('.', ',')}%</td>
                      <td>
                        <strong>${r.sellThroughPct === null ? 'Indisponível' : `${r.sellThroughPct.toFixed(1).replace('.', ',')}%`}</strong>
                        <div class="hm-hint">${escapeHtml(r.sellThroughNote)}</div>
                      </td>
                      <td><button type="button" class="hm-link-btn" data-filter-inventory-cat="${escapeHtml(r.targetFilter)}">Ver origem</button></td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>

            <div class="hm-mobile-cards">
              ${list
                .map(
                  (r) => `
                <article class="hm-record-card">
                  <div class="hm-record-head">
                    <strong class="hm-record-title">${escapeHtml(r.group)}</strong>
                    ${r.sampleOk ? badgeHtml(`Amostra: ${r.unitsSold} un.`, 'action', '●') : badgeHtml(`Amostra pequena (${r.unitsSold})`, 'attention', '!')}
                  </div>
                  <dl class="hm-dl-grid">
                    <div><dt>Lucro total</dt><dd class="hm-num">${formatBRL(r.totalProfitCents)}</dd></div>
                    <div><dt>Lucro unitário</dt><dd class="hm-num">${formatBRL(r.unitProfitCents)}</dd></div>
                    <div><dt>Giro (med./méd.)</dt><dd class="hm-num">${state.dashSource === 'legado' ? 'Indisponível' : `${r.medianDays}d / ${r.avgDays}d`}</dd></div>
                    <div><dt>Margem / ROI</dt><dd class="hm-num">${r.marginPct.toFixed(1).replace('.', ',')}% / ${r.roiPct.toFixed(1).replace('.', ',')}%</dd></div>
                  </dl>
                  <p class="hm-hint">Sell-through: ${r.sellThroughPct === null ? 'Indisponível' : `${r.sellThroughPct.toFixed(1).replace('.', ',')}%`} · ${escapeHtml(r.sellThroughNote)}</p>
                  <div><button type="button" class="hm-link-btn" data-filter-inventory-cat="${escapeHtml(r.targetFilter)}">Abrir itens desta categoria</button></div>
                </article>
              `
                )
                .join('')}
            </div>
          `
          }
        </section>
      `;
    } else if (state.dashTab === 'aquisicoes') {
      const closed = state.acquisitions.filter((a) => a.closingDays !== null);
      const open = state.acquisitions.filter((a) => a.closingDays === null);

      const renderAcqRow = (a) => {
        const pctPaid =
          a.paidCents && a.paidCents > 0 ? `${((a.recoveredCashCents / a.paidCents) * 100).toFixed(1).replace('.', ',')}%` : 'Indisponível';
        const pctContracted =
          a.contractedCostCents && a.contractedCostCents > 0
            ? `${((a.recoveredCashCents / a.contractedCostCents) * 100).toFixed(1).replace('.', ',')}%`
            : 'Indisponível';
        return `
          <tr>
            <td>
              <strong>${escapeHtml(a.title)}</strong>
              <div class="hm-hint">${escapeHtml(a.type)} · ${escapeHtml(a.dateBr)}</div>
            </td>
            <td>${badgeHtml(a.status, a.statusTone, statusSymbol(a.statusTone))}</td>
            <td class="hm-num">
              ${formatBRL(a.contractedCostCents)}
              <div class="hm-hint">Pago: ${formatBRL(a.paidCents)}</div>
            </td>
            <td class="hm-num">
              ${formatBRL(a.recoveredCashCents)}
              <div class="hm-hint">Pago: ${pctPaid} · Contr.: ${pctContracted}</div>
            </td>
            <td class="hm-num" style="font-weight:700;color:${a.realizedProfitCents !== null && a.realizedProfitCents < 0 ? 'var(--hm-loss)' : 'var(--hm-text)'}">
              ${formatBRL(a.realizedProfitCents)}
            </td>
            <td class="hm-num">${a.recoveryDays ? `${a.recoveryDays} d` : 'Não recuperado'}</td>
            <td><button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(a.id)}">Detalhe</button></td>
          </tr>
        `;
      };

      const renderAcqCard = (a) => `
        <article class="hm-record-card">
          <div class="hm-record-head">
            <strong class="hm-record-title">${escapeHtml(a.title)}</strong>
            ${badgeHtml(a.status, a.statusTone, statusSymbol(a.statusTone))}
          </div>
          <dl class="hm-dl-grid">
            <div><dt>Custo contratado</dt><dd class="hm-num">${formatBRL(a.contractedCostCents)}</dd></div>
            <div><dt>Desembolso pago</dt><dd class="hm-num">${formatBRL(a.paidCents)}</dd></div>
            <div><dt>Recuperação líquida</dt><dd class="hm-num">${formatBRL(a.recoveredCashCents)}</dd></div>
            <div><dt>Lucro realizado</dt><dd class="hm-num">${formatBRL(a.realizedProfitCents)}</dd></div>
          </dl>
          ${a.projectedExtraCents > 0 ? `<p class="hm-hint">Projeção separada (estimativa): ${formatBRL(a.projectedExtraCents)} — nunca comparada ao lucro fechado.</p>` : ''}
          <div><button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(a.id)}">Abrir detalhe da aquisição</button></div>
        </article>
      `;

      tabBody = `
        <div class="hm-callout hm-callout-attention">
          <div class="hm-callout-title">Lotes fechados vs abertos, recuperação de capital e projeções (D-22)</div>
          <p>Melhores e piores aquisições definitivas consideram lotes encerrados com custo completo. A recuperação exibe tanto o percentual sobre o valor já pago quanto sobre o custo contratado, sem misturar sinais devolvíveis nem projeções.</p>
        </div>

        <section class="hm-panel" aria-labelledby="sec-lotes-fechados">
          <div class="hm-section-head">
            <div>
              <h2 id="sec-lotes-fechados" class="hm-section-title">Lotes encerrados — melhores e piores aquisições (definitivo)</h2>
              <p class="hm-section-meta">Prejuízos reais aparecem negativos; nunca são mascarados como zero.</p>
            </div>
          </div>
          <div class="hm-desktop-table hm-table-wrap">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Aquisição</th>
                  <th>Situação</th>
                  <th class="hm-num">Contratado / Pago</th>
                  <th class="hm-num">Recuperação de caixa (D-22)</th>
                  <th class="hm-num">Lucro realizado</th>
                  <th class="hm-num">Prazo recup.</th>
                  <th>Ação</th>
                </tr>
              </thead>
              <tbody>${closed.map(renderAcqRow).join('')}</tbody>
            </table>
          </div>
          <div class="hm-mobile-cards">${closed.map(renderAcqCard).join('')}</div>
        </section>

        <section class="hm-panel" aria-labelledby="sec-lotes-abertos">
          <div class="hm-section-head">
            <div>
              <h2 id="sec-lotes-abertos" class="hm-section-title">Lotes em andamento / abertos (projeção separada do realizado)</h2>
              <p class="hm-section-meta">Itens com alocação pendente, custo desconhecido ou troca múltipla (D-07) exibem lucro indisponível.</p>
            </div>
          </div>
          <div class="hm-desktop-table hm-table-wrap">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Aquisição</th>
                  <th>Situação</th>
                  <th class="hm-num">Contratado / Pago</th>
                  <th class="hm-num">Recuperação de caixa (D-22)</th>
                  <th class="hm-num">Lucro realizado</th>
                  <th class="hm-num">Prazo recup.</th>
                  <th>Ação</th>
                </tr>
              </thead>
              <tbody>${open.map(renderAcqRow).join('')}</tbody>
            </table>
          </div>
          <div class="hm-mobile-cards">${open.map(renderAcqCard).join('')}</div>
        </section>
      `;
    } else if (state.dashTab === 'patrimonio') {
      const realSnaps = state.patrimonySnapshots.filter((p) => p.nature.startsWith('Real'));
      const projSnaps = state.patrimonySnapshots.filter((p) => !p.nature.startsWith('Real'));

      tabBody = `
        <div class="hm-callout hm-callout-action">
          <div class="hm-callout-title">Evolução patrimonial (Escopo opcional · Decisões D-17 e D-23)</div>
          <p>Fotografias históricas ficam separadas da receita operacional. Bens pessoais (PC próprio, notebook, celular) nunca entram como estoque de revenda nem lucro da empresa.</p>
        </div>

        <section class="hm-panel" aria-labelledby="sec-patrimonio">
          <div class="hm-section-head">
            <div>
              <h2 id="sec-patrimonio" class="hm-section-title">Fotografias patrimoniais conciliadas (ilustrativo)</h2>
              <p class="hm-section-meta">Dinheiro + Estoque conciliado sem somar agregado duas vezes; projeções separadas abaixo.</p>
            </div>
            <label class="hm-check-label">
              <input type="checkbox" data-toggle-personal-assets ${state.showPersonalAssets ? 'checked' : ''}>
              <span>Exibir coluna separada de bens pessoais (opcional D-17)</span>
            </label>
          </div>

          <div class="hm-desktop-table hm-table-wrap">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Período</th>
                  <th>Natureza</th>
                  <th class="hm-num">Caixa (detalhe)</th>
                  <th class="hm-num">Estoque a custo</th>
                  <th class="hm-num">Empresarial conciliado</th>
                  ${state.showPersonalAssets ? '<th class="hm-num">Bens pessoais (fora da empresa)</th>' : ''}
                </tr>
              </thead>
              <tbody>
                ${realSnaps
                  .map(
                    (p) => `
                  <tr>
                    <td><strong>${escapeHtml(p.period)}</strong></td>
                    <td>${badgeHtml(p.nature, 'gain', '✓')}</td>
                    <td class="hm-num">${formatBRL(p.cashCents)}</td>
                    <td class="hm-num">${formatBRL(p.stockCostCents)}</td>
                    <td class="hm-num" style="font-weight:700">${formatBRL(p.cashAndStockTotalCents)}</td>
                    ${state.showPersonalAssets ? `<td class="hm-num">${formatBRL(p.personalAssetsCents)}<div class="hm-hint">${escapeHtml(p.personalDetail)}</div></td>` : ''}
                  </tr>
                `
                  )
                  .join('')}
                ${projSnaps
                  .map(
                    (p) => `
                  <tr>
                    <td><strong>${escapeHtml(p.period)}</strong></td>
                    <td>${badgeHtml(p.nature, 'attention', '!')}</td>
                    <td class="hm-num">Indisponível</td>
                    <td class="hm-num">Indisponível</td>
                    <td class="hm-num">${formatBRL(p.cashAndStockTotalCents)} <span class="hm-hint">(projeção)</span></td>
                    ${state.showPersonalAssets ? `<td class="hm-num">${formatBRL(p.personalAssetsCents)}</td>` : ''}
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>

          <div class="hm-mobile-cards">
            ${state.patrimonySnapshots
              .map(
                (p) => `
              <article class="hm-record-card">
                <div class="hm-record-head">
                  <strong class="hm-record-title">${escapeHtml(p.period)}</strong>
                  ${badgeHtml(p.nature, p.nature.startsWith('Real') ? 'gain' : 'attention', p.nature.startsWith('Real') ? '✓' : '!')}
                </div>
                <dl class="hm-dl-grid">
                  <div><dt>Caixa</dt><dd class="hm-num">${formatBRL(p.cashCents)}</dd></div>
                  <div><dt>Estoque a custo</dt><dd class="hm-num">${formatBRL(p.stockCostCents)}</dd></div>
                  <div><dt>Empresarial conciliado</dt><dd class="hm-num">${formatBRL(p.cashAndStockTotalCents)}</dd></div>
                  ${state.showPersonalAssets ? `<div><dt>Bens pessoais (separado)</dt><dd class="hm-num">${formatBRL(p.personalAssetsCents)}</dd></div>` : ''}
                </dl>
              </article>
            `
              )
              .join('')}
          </div>

          <div class="hm-actions-row" style="margin-top:0.85rem">
            <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-open-import-patrimonio>Abrir importação patrimonial (RF-10.5)</button>
          </div>
        </section>
      `;
    }

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Dashboard e inteligência comercial</h1>
            <p class="hm-page-desc">Valores ilustrativos de exemplo para validação de UX-01. Nenhuma regra financeira entra em vigor por aparecer neste protótipo.</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-primary" data-open-new-op>Nova operação</button>
          </div>
        </div>
        ${tabsHtml}
        ${filtersHtml}
        ${tabBody}
      </div>
    `;
  }

  // =========================================================================
  // JORNADA 1A · AQUISIÇÕES (LISTA, WIZARD 3 ETAPAS E DETALHE)
  // =========================================================================
  function renderAcquisitionsList() {
    const simulated = renderSimulatedState('Aquisições e lotes', 'Registrar primeira aquisição', 'aquisicao-nova');
    if (simulated) return simulated;

    const filtered = state.acquisitions.filter((a) => {
      if (state.acqFilterCost === 'todos') return true;
      return a.costStatus === state.acqFilterCost;
    });

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Aquisições e lotes</h1>
            <p class="hm-page-desc">Cadastre PC completo, kit, lote ou peça avulsa, acompanhe alocação de custo e recuperação de capital.</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-primary" data-nav="aquisicao-nova">Nova aquisição</button>
          </div>
        </div>

        <div class="hm-callout hm-callout-attention">
          <div class="hm-callout-title">Alocação de custos e despesas de entrada (D-04 e D-05 pendentes)</div>
          <p>Lotes com alocação pendente ou custo desconhecido ficam explicitamente sinalizados e não exibem lucro individual definitivo até a confirmação do custo (RF-01 / CA-14).</p>
        </div>

        <section class="hm-panel" aria-label="Filtros de aquisições">
          <div class="hm-actions-row" role="group" aria-label="Filtrar por situação de custo">
            ${[
              ['todos', 'Todas as aquisições'],
              ['alocado', 'Custo alocado'],
              ['pendente_alocacao', 'Alocação pendente'],
              ['desconhecido', 'Custo desconhecido'],
            ]
              .map(
                ([val, label]) => `
              <button type="button" class="hm-tab" data-acq-filter="${val}" aria-pressed="${state.acqFilterCost === val}">${escapeHtml(label)}</button>
            `
              )
              .join('')}
          </div>
        </section>

        <section class="hm-panel" aria-labelledby="lista-aquisicoes-titulo">
          <div class="hm-section-head">
            <h2 id="lista-aquisicoes-titulo" class="hm-section-title">Lotes de exemplo (${filtered.length})</h2>
            <span class="hm-section-meta">Clique para abrir itens, linha do tempo e recuperação</span>
          </div>

          <div class="hm-desktop-table hm-table-wrap">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Aquisição</th>
                  <th>Situação</th>
                  <th class="hm-num">Custo contratado</th>
                  <th class="hm-num">Desembolso pago</th>
                  <th class="hm-num">Recuperado</th>
                  <th class="hm-num">Lucro realizado</th>
                  <th>Ação</th>
                </tr>
              </thead>
              <tbody>
                ${filtered
                  .map(
                    (a) => `
                  <tr>
                    <td>
                      <strong>${escapeHtml(a.title)}</strong>
                      <div class="hm-hint">${escapeHtml(a.id)} · ${escapeHtml(a.type)} · ${escapeHtml(a.dateBr)} · ${escapeHtml(a.allocationMode)}</div>
                    </td>
                    <td>${badgeHtml(a.status, a.statusTone, statusSymbol(a.statusTone))}</td>
                    <td class="hm-num">${formatBRL(a.contractedCostCents)}</td>
                    <td class="hm-num">${formatBRL(a.paidCents)}</td>
                    <td class="hm-num">${formatBRL(a.recoveredCashCents)}</td>
                    <td class="hm-num">${formatBRL(a.realizedProfitCents)}</td>
                    <td><button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(a.id)}">Abrir detalhe</button></td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>

          <div class="hm-mobile-cards">
            ${filtered
              .map(
                (a) => `
              <article class="hm-record-card">
                <div class="hm-record-head">
                  <div>
                    <strong class="hm-record-title">${escapeHtml(a.title)}</strong>
                    <p class="hm-record-sub">${escapeHtml(a.id)} · ${escapeHtml(a.type)} · ${escapeHtml(a.dateBr)}</p>
                  </div>
                  ${badgeHtml(a.status, a.statusTone, statusSymbol(a.statusTone))}
                </div>
                <dl class="hm-dl-grid">
                  <div><dt>Custo contratado</dt><dd class="hm-num">${formatBRL(a.contractedCostCents)}</dd></div>
                  <div><dt>Pago (caixa)</dt><dd class="hm-num">${formatBRL(a.paidCents)}</dd></div>
                  <div><dt>Recuperado</dt><dd class="hm-num">${formatBRL(a.recoveredCashCents)}</dd></div>
                  <div><dt>Lucro realizado</dt><dd class="hm-num">${formatBRL(a.realizedProfitCents)}</dd></div>
                </dl>
                <div><button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(a.id)}">Abrir detalhe e itens</button></div>
              </article>
            `
              )
              .join('')}
          </div>
        </section>
      </div>
    `;
  }

  function renderAcquisitionWizard() {
    const simulated = renderSimulatedState('Nova aquisição', 'Voltar à lista de aquisições', 'aquisicoes');
    if (simulated) return simulated;

    const w = state.acqWizard;
    const contractedCents = w.costMode === 'desconhecido' ? null : parseReaisToCents(w.contractedReais);
    const expenseCents = w.costMode === 'desconhecido' ? 0 : parseReaisToCents(w.entryExpenseReais) || 0;
    const distributableCents = contractedCents === null ? null : contractedCents + expenseCents;
    const paidCents =
      w.costMode === 'desconhecido'
        ? null
        : w.paymentMode === 'vista'
          ? distributableCents
          : w.paymentMode === 'prazo'
            ? 0
            : parseReaisToCents(w.paidNowReais) || 0;

    // Calcula prévia de custos por componente
    let computedAlloc = w.components.map(() => null);
    if (w.costMode !== 'desconhecido' && w.allocationMode === 'proporcional' && distributableCents !== null) {
      computedAlloc = allocateLargestRemainder(
        distributableCents,
        w.components.map((c) => c.weight)
      );
    } else if (w.costMode !== 'desconhecido' && w.allocationMode === 'manual') {
      computedAlloc = w.components.map((c) => c.manualCents);
    }
    const allocatedSum = computedAlloc.reduce((acc, v) => acc + (v || 0), 0);
    const allocDiff = distributableCents !== null ? distributableCents - allocatedSum : 0;

    const steps = [
      { n: 1, label: 'Dados da compra' },
      { n: 2, label: 'Componentes e custo' },
      { n: 3, label: 'Revisão e confirmação' },
    ];

    let stepContent = '';
    if (w.step === 1) {
      stepContent = `
        <section class="hm-panel">
          <h2 class="hm-section-title" style="margin-bottom:0.85rem">1. Dados da aquisição e pagamento</h2>
          <div class="hm-form-grid">
            <div class="hm-field">
              <label class="hm-label" for="acq-type">Tipo de operação</label>
              <select id="acq-type" class="hm-select" data-acq-field="type">
                ${['PC completo', 'Kit', 'Lote', 'Peça avulsa']
                  .map((t) => `<option value="${t}" ${w.type === t ? 'selected' : ''}>${t}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="hm-field">
              <label class="hm-label" for="acq-date">Data da aquisição (competência · D-06)</label>
              <input id="acq-date" type="date" class="hm-input" value="${escapeHtml(w.date)}" data-acq-field="date">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="acq-title">Título identificador</label>
              <input id="acq-title" type="text" autocomplete="off" class="hm-input" value="${escapeHtml(w.title)}" placeholder="Ex.: PC Gamer RTX 4060…" data-acq-field="title">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="acq-seller">Vendedor / origem (opcional)</label>
              <input id="acq-seller" type="text" autocomplete="off" class="hm-input" value="${escapeHtml(w.seller)}" placeholder="Ex.: Particular ou fornecedor…" data-acq-field="seller">
            </div>
          </div>

          <fieldset class="hm-fieldset" style="margin-top:1rem">
            <legend>Situação do custo de aquisição (RF-01)</legend>
            <div class="hm-actions-row">
              <label class="hm-check-label">
                <input type="radio" name="acq-cost-mode" value="conhecido" data-acq-field="costMode" ${w.costMode === 'conhecido' ? 'checked' : ''}>
                <span>Custo conhecido</span>
              </label>
              <label class="hm-check-label">
                <input type="radio" name="acq-cost-mode" value="pendente" data-acq-field="costMode" ${w.costMode === 'pendente' ? 'checked' : ''}>
                <span>Custo conhecido, alocar componentes depois</span>
              </label>
              <label class="hm-check-label">
                <input type="radio" name="acq-cost-mode" value="desconhecido" data-acq-field="costMode" ${w.costMode === 'desconhecido' ? 'checked' : ''}>
                <span>Custo desconhecido (ausente ≠ zero)</span>
              </label>
            </div>
          </fieldset>

          ${
            w.costMode === 'desconhecido'
              ? `
            <div class="hm-callout hm-callout-attention" style="margin-top:0.85rem">
              <div class="hm-callout-title">Custo desconhecido registrado como ausente</div>
              <p>O lote e seus itens ficarão sinalizados como custo desconhecido. Lucro individual e ROI permanecerão como “Indisponível” até complemento, sem presumir R$ 0,00.</p>
            </div>
          `
              : `
            <div class="hm-form-grid" style="margin-top:0.9rem">
              <div class="hm-field">
                <label class="hm-label" for="acq-contracted">Valor contratado (R$)</label>
                <input id="acq-contracted" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.contractedReais)}" placeholder="Ex.: 3500,00…" data-acq-field="contractedReais">
              </div>
              <div class="hm-field">
                <label class="hm-label" for="acq-expense">Despesas iniciais de entrada (frete/retirada · D-05)</label>
                <input id="acq-expense" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.entryExpenseReais)}" placeholder="Ex.: 100,00…" data-acq-field="entryExpenseReais">
                <span class="hm-hint">Decisão D-05 pendente: confirmar se entra no custo distribuível.</span>
              </div>
              <div class="hm-field">
                <label class="hm-label" for="acq-pay-mode">Condição de pagamento (Caixa ≠ Competência)</label>
                <select id="acq-pay-mode" class="hm-select" data-acq-field="paymentMode">
                  <option value="vista" ${w.paymentMode === 'vista' ? 'selected' : ''}>Pago integralmente à vista</option>
                  <option value="parcial" ${w.paymentMode === 'parcial' ? 'selected' : ''}>Pagamento parcial (restante a pagar)</option>
                  <option value="prazo" ${w.paymentMode === 'prazo' ? 'selected' : ''}>A prazo (R$ 0,00 pago hoje)</option>
                </select>
              </div>
              ${
                w.paymentMode === 'parcial'
                  ? `
                <div class="hm-field">
                  <label class="hm-label" for="acq-paid-now">Valor desembolsado agora (Caixa · R$)</label>
                  <input id="acq-paid-now" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.paidNowReais)}" placeholder="Ex.: 2000,00…" data-acq-field="paidNowReais">
                </div>
              `
                  : ''
              }
              <div class="hm-field">
                <label class="hm-label" for="acq-cash-date">Data efetiva do pagamento (Caixa)</label>
                <input id="acq-cash-date" type="date" class="hm-input" value="${escapeHtml(w.cashDate)}" data-acq-field="cashDate">
              </div>
            </div>
          `
          }

          <div class="hm-actions-row" style="margin-top:1.1rem;justify-content:flex-end">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="aquisicoes">Cancelar</button>
            <button type="button" class="hm-btn hm-btn-primary" data-acq-step="2">Avançar para componentes</button>
          </div>
        </section>
      `;
    } else if (w.step === 2) {
      stepContent = `
        <section class="hm-panel">
          <div class="hm-section-head">
            <div>
              <h2 class="hm-section-title">2. Componentes recebidos e alocação de custo</h2>
              <p class="hm-section-meta">Cada unidade física recebe SKU próprio. Custo distribuível: <strong class="hm-num">${formatBRL(distributableCents)}</strong></p>
            </div>
            <div class="hm-actions-row">
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-acq-demo-100>Simular divisão 34/33/33 (CA-02)</button>
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-acq-add-comp>Adicionar componente</button>
            </div>
          </div>

          ${
            w.costMode === 'desconhecido'
              ? `
            <div class="hm-callout hm-callout-attention" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Custo desconhecido selecionado na etapa 1</div>
              <p>Os componentes serão cadastrados sem custo atribuído (ausente ≠ zero).</p>
            </div>
          `
              : `
            <div class="hm-actions-row" style="margin-bottom:0.85rem" role="group" aria-label="Modo de alocação de custo">
              <button type="button" class="hm-tab" data-acq-alloc-mode="proporcional" aria-pressed="${w.allocationMode === 'proporcional'}">Proporcional (maior resto · D-04)</button>
              <button type="button" class="hm-tab" data-acq-alloc-mode="manual" aria-pressed="${w.allocationMode === 'manual'}">Manual em centavos</button>
              <button type="button" class="hm-tab" data-acq-alloc-mode="pendente" aria-pressed="${w.allocationMode === 'pendente'}">Deixar alocação pendente</button>
            </div>
          `
          }

          ${
            w.allocationMode === 'pendente' || w.costMode === 'pendente'
              ? `
            <div class="hm-callout hm-callout-attention" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Alocação pendente sinalizada</div>
              <p>Você poderá cadastrar as peças agora e distribuir o custo depois. Enquanto pendente, o lucro individual das unidades ficará indisponível (RF-01).</p>
            </div>
          `
              : ''
          }

          <div class="hm-mobile-cards" style="display:flex;margin-bottom:0.85rem">
            ${w.components
              .map((c, idx) => {
                const costVal = computedAlloc[idx];
                return `
                <div class="hm-panel-subtle">
                  <div class="hm-record-head" style="margin-bottom:0.5rem">
                    <strong>Unidade ${idx + 1}</strong>
                    ${
                      w.components.length > 1
                        ? `<button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-acq-remove-comp="${idx}">Remover</button>`
                        : ''
                    }
                  </div>
                  <div class="hm-form-grid">
                    <div class="hm-field">
                      <label class="hm-label" for="comp-name-${idx}">Modelo / descrição</label>
                      <input id="comp-name-${idx}" type="text" class="hm-input" value="${escapeHtml(c.name)}" data-comp-idx="${idx}" data-comp-field="name">
                    </div>
                    <div class="hm-field">
                      <label class="hm-label" for="comp-cat-${idx}">Categoria e condição</label>
                      <div class="hm-actions-row">
                        <select id="comp-cat-${idx}" class="hm-select" style="flex:1" data-comp-idx="${idx}" data-comp-field="category">
                          ${['GPU', 'CPU', 'Fonte', 'Placa-mãe', 'SSD / RAM', 'Monitor']
                            .map((cat) => `<option value="${cat}" ${c.category === cat ? 'selected' : ''}>${cat}</option>`)
                            .join('')}
                        </select>
                        <select aria-label="Condição da unidade ${idx + 1}" class="hm-select" style="flex:1" data-comp-idx="${idx}" data-comp-field="condition">
                          ${['Novo aberto', 'Seminovo', 'Usado', 'Com defeito']
                            .map((cond) => `<option value="${cond}" ${c.condition === cond ? 'selected' : ''}>${cond}</option>`)
                            .join('')}
                        </select>
                      </div>
                    </div>
                    <div class="hm-field">
                      <label class="hm-label" for="comp-status-${idx}">Situação inicial</label>
                      <select id="comp-status-${idx}" class="hm-select" data-comp-idx="${idx}" data-comp-field="status">
                        ${['Disponível', 'Aguardando avaliação', 'Em manutenção']
                          .map((st) => `<option value="${st}" ${c.status === st ? 'selected' : ''}>${st}</option>`)
                          .join('')}
                      </select>
                    </div>
                    <div class="hm-field">
                      <label class="hm-label" for="comp-cost-${idx}">
                        ${w.allocationMode === 'proporcional' ? 'Peso / estimativa de revenda (R$)' : w.allocationMode === 'manual' ? 'Custo atribuído manual (R$)' : 'Custo atribuído'}
                      </label>
                      ${
                        w.costMode === 'desconhecido' || w.allocationMode === 'pendente'
                          ? `<input id="comp-cost-${idx}" type="text" class="hm-input" value="Indisponível (${w.costMode === 'desconhecido' ? 'custo desconhecido' : 'alocação pendente'})" disabled>`
                          : w.allocationMode === 'proporcional'
                            ? `<input id="comp-cost-${idx}" type="number" min="1" step="1" class="hm-input hm-num" value="${escapeHtml(c.weight)}" data-comp-idx="${idx}" data-comp-field="weight">
                               <span class="hm-hint">Parcela calculada (ilustrativo): <strong class="hm-num">${formatBRL(costVal)}</strong></span>`
                            : `<input id="comp-cost-${idx}" type="text" inputmode="decimal" class="hm-input hm-num" value="${escapeHtml(centsToInput(c.manualCents))}" data-comp-idx="${idx}" data-comp-field="manualCents">`
                      }
                    </div>
                  </div>
                </div>
              `;
              })
              .join('')}
          </div>

          ${
            w.costMode !== 'desconhecido' && w.allocationMode !== 'pendente'
              ? `
            <div class="hm-callout ${allocDiff === 0 ? 'hm-callout-gain' : 'hm-callout-loss'}">
              <div class="hm-callout-title">Conferência de soma exata: ${formatBRL(allocatedSum)} de ${formatBRL(distributableCents)}</div>
              <p>${allocDiff === 0 ? 'A soma das parcelas bate exatamente com o custo distribuível (centavos exatos).' : `Diferença de ${formatBRL(Math.abs(allocDiff))}. Ajuste os valores manuais ou use alocação proporcional antes de confirmar.`}</p>
            </div>
          `
              : ''
          }

          <div class="hm-actions-row" style="margin-top:1rem;justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-acq-step="1">Voltar aos dados</button>
            <button type="button" class="hm-btn hm-btn-primary" data-acq-step="3">Revisar antes de confirmar</button>
          </div>
        </section>
      `;
    } else {
      const pendingAlloc = w.costMode === 'pendente' || w.allocationMode === 'pendente';
      const unknownCost = w.costMode === 'desconhecido';
      const canConfirm = unknownCost || pendingAlloc || allocDiff === 0;

      stepContent = `
        <section class="hm-panel">
          <h2 class="hm-section-title" style="margin-bottom:0.75rem">3. Revisão antes de confirmar a aquisição</h2>
          <div class="hm-kpi-grid" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Operação e competência</p>
              <p class="hm-record-title">${escapeHtml(w.title)}</p>
              <p class="hm-hint">${escapeHtml(w.type)} · Data: ${escapeHtml(w.date)} · ${w.components.length} unidade(s)</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Custo distribuível</p>
              <p class="hm-kpi-value hm-num">${unknownCost ? 'Desconhecido' : formatBRL(distributableCents)}</p>
              <p class="hm-hint">Contratado: ${formatBRL(contractedCents)} + Entrada (D-05): ${formatBRL(expenseCents)}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Caixa efetivo agora</p>
              <p class="hm-kpi-value hm-num">${unknownCost ? 'Não informado' : formatBRL(paidCents)}</p>
              <p class="hm-hint">Obrigação restante: ${unknownCost ? 'Desconhecida' : formatBRL(Math.max(0, (distributableCents || 0) - (paidCents || 0)))}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Situação da alocação</p>
              <div style="margin-top:0.25rem">
                ${
                  unknownCost
                    ? badgeHtml('Custo desconhecido', 'attention', '!')
                    : pendingAlloc
                      ? badgeHtml('Alocação pendente', 'attention', '!')
                      : badgeHtml('Soma exata conferida', 'gain', '✓')
                }
              </div>
            </div>
          </div>

          <div class="hm-table-wrap" style="margin-bottom:1rem">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Componente</th>
                  <th>Categoria / condição</th>
                  <th>Situação</th>
                  <th class="hm-num">Custo atribuído</th>
                </tr>
              </thead>
              <tbody>
                ${w.components
                  .map(
                    (c, idx) => `
                  <tr>
                    <td><strong>${escapeHtml(c.name)}</strong></td>
                    <td>${escapeHtml(c.category)} · ${escapeHtml(c.condition)}</td>
                    <td>${badgeHtml(c.status, c.status === 'Disponível' ? 'gain' : 'attention', statusSymbol(c.status === 'Disponível' ? 'gain' : 'attention'))}</td>
                    <td class="hm-num">${unknownCost || pendingAlloc ? 'Indisponível' : formatBRL(computedAlloc[idx])}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>

          <div class="hm-callout hm-callout-action" style="margin-bottom:1rem">
            <div class="hm-callout-title">Simulação local de UX-01 (persistência real em EST-01)</div>
            <p>Confirmar aqui grava apenas na sessão atual deste navegador para validar o fluxo até o detalhe do lote e o estoque.</p>
          </div>

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-acq-step="2">Voltar aos componentes</button>
            <button type="button" class="hm-btn hm-btn-primary" data-acq-confirm ${canConfirm ? '' : 'disabled'}>Confirmar entrada da aquisição</button>
          </div>
        </section>
      `;
    }

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Nova aquisição</h1>
            <p class="hm-page-desc">Fluxo em etapas para evitar formulários extensos em tela única (Seção 5.1 / RF-01).</p>
          </div>
          <button type="button" class="hm-btn hm-btn-subtle" data-nav="aquisicoes">Voltar para aquisições</button>
        </div>

        <ol class="hm-stepper" aria-label="Etapas da nova aquisição">
          ${steps
            .map((s) => {
              const cls = s.n === w.step ? 'hm-step-active' : s.n < w.step ? 'hm-step-done' : '';
              return `
                <li>
                  <button type="button" class="hm-step hm-step-btn ${cls}" data-acq-step="${s.n}" ${s.n === w.step ? 'aria-current="step"' : ''}>
                    <span class="hm-step-num">${s.n}</span>
                    <span>${escapeHtml(s.label)}</span>
                  </button>
                </li>
              `;
            })
            .join('')}
        </ol>

        ${stepContent}
      </div>
    `;
  }

  function renderAcquisitionDetail() {
    const simulated = renderSimulatedState('Detalhe da aquisição', 'Voltar às aquisições', 'aquisicoes');
    if (simulated) return simulated;

    const acq = state.acquisitions.find((a) => a.id === state.routeParam) || state.acquisitions[0];
    const items = state.inventory.filter((it) => it.acquisitionId === acq.id);
    const pctPaid =
      acq.paidCents && acq.paidCents > 0 ? `${((acq.recoveredCashCents / acq.paidCents) * 100).toFixed(1).replace('.', ',')}%` : 'Indisponível';
    const pctContracted =
      acq.contractedCostCents && acq.contractedCostCents > 0
        ? `${((acq.recoveredCashCents / acq.contractedCostCents) * 100).toFixed(1).replace('.', ',')}%`
        : 'Indisponível';

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <div class="hm-actions-row" style="margin-bottom:0.35rem">
              ${badgeHtml(acq.status, acq.statusTone, statusSymbol(acq.statusTone))}
              <span class="hm-hint">${escapeHtml(acq.id)} · ${escapeHtml(acq.type)} · ${escapeHtml(acq.dateBr)} · ${acq.ageDays} dias</span>
            </div>
            <h1 class="hm-page-title">${escapeHtml(acq.title)}</h1>
            <p class="hm-page-desc">${escapeHtml(acq.notes)}</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="aquisicoes">Voltar às aquisições</button>
            <button type="button" class="hm-btn hm-btn-primary" data-nav="troca-nova">Registrar troca</button>
          </div>
        </div>

        <section class="hm-kpi-grid" aria-label="Resumo financeiro da aquisição">
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Custo contratado e pago</span>
            <span class="hm-kpi-value">${formatBRL(acq.contractedCostCents)}</span>
            <span class="hm-kpi-foot">Pago: ${formatBRL(acq.paidCents)} · ${escapeHtml(acq.paymentStatus)}</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Recuperação líquida de caixa (D-22)</span>
            <span class="hm-kpi-value hm-kpi-value-gain">${formatBRL(acq.recoveredCashCents)}</span>
            <span class="hm-kpi-foot">Sobre pago: ${pctPaid} · Sobre contratado: ${pctContracted}</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Lucro realizado acumulado</span>
            <span class="hm-kpi-value ${acq.realizedProfitCents !== null && acq.realizedProfitCents < 0 ? 'hm-kpi-value-loss' : ''}">${formatBRL(acq.realizedProfitCents)}</span>
            <span class="hm-kpi-foot">${acq.realizedProfitCents === null ? 'Indisponível (alocação, custo ou D-07 pendente)' : 'Somente saídas concluídas com custo válido'}</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Recebíveis e remanescente</span>
            <span class="hm-kpi-value">${formatBRL(acq.receivablesCents)}</span>
            <span class="hm-kpi-foot">Estoque a custo: ${formatBRL(acq.remainingStockCostCents)} · Projeção separada: ${formatBRL(acq.projectedExtraCents)}</span>
          </div>
        </section>

        <section class="hm-panel" aria-labelledby="acq-itens-titulo">
          <div class="hm-section-head">
            <div>
              <h2 id="acq-itens-titulo" class="hm-section-title">Itens e descendentes vinculados (${items.length})</h2>
              <p class="hm-section-meta">Inclui peças originais e itens recebidos em cadeias de trocas.</p>
            </div>
          </div>

          ${
            items.length === 0
              ? `<p class="hm-page-desc">Neste exemplo resumido, os componentes encerrados já foram liquidados ou não constam como unidades ativas.</p>`
              : `
            <div class="hm-desktop-table hm-table-wrap">
              <table class="hm-table">
                <thead>
                  <tr>
                    <th>SKU / Item</th>
                    <th>Origem / Linhagem</th>
                    <th>Situação</th>
                    <th class="hm-num">Custo atribuído</th>
                    <th class="hm-num">Anúncio / Venda</th>
                    <th>Ação</th>
                  </tr>
                </thead>
                <tbody>
                  ${items
                    .map(
                      (it) => `
                    <tr>
                      <td><strong>${escapeHtml(it.title)}</strong><div class="hm-hint" translate="no">${escapeHtml(it.sku)} · ${escapeHtml(it.condition)}</div></td>
                      <td>${escapeHtml(it.originSummary)}</td>
                      <td>${badgeHtml(it.status, it.statusTone, statusSymbol(it.statusTone))}</td>
                      <td class="hm-num">${formatBRL(it.costCents)}<div class="hm-hint">${escapeHtml(it.costNote)}</div></td>
                      <td class="hm-num">${it.soldPriceCents ? `Vendido: ${formatBRL(it.soldPriceCents)}` : formatBRL(it.announcedPriceCents)}</td>
                      <td><button type="button" class="hm-link-btn" data-open-item="${escapeHtml(it.id)}">Detalhe do item</button></td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
            <div class="hm-mobile-cards">
              ${items
                .map(
                  (it) => `
                <article class="hm-record-card">
                  <div class="hm-record-head">
                    <strong class="hm-record-title">${escapeHtml(it.title)}</strong>
                    ${badgeHtml(it.status, it.statusTone, statusSymbol(it.statusTone))}
                  </div>
                  <p class="hm-hint">${escapeHtml(it.originSummary)} · ${escapeHtml(it.costNote)}</p>
                  <div><button type="button" class="hm-link-btn" data-open-item="${escapeHtml(it.id)}">Abrir detalhe e histórico</button></div>
                </article>
              `
                )
                .join('')}
            </div>
          `
          }
        </section>

        <section class="hm-panel" aria-labelledby="acq-timeline-titulo">
          <h2 id="acq-timeline-titulo" class="hm-section-title" style="margin-bottom:0.75rem">Linha do tempo do lote</h2>
          <ol class="hm-timeline">
            ${acq.timeline
              .map(
                (ev) => `
              <li class="hm-timeline-item">
                <div class="hm-record-head">
                  <strong>${escapeHtml(ev.kind)}</strong>
                  <span class="hm-hint hm-num">${escapeHtml(ev.date)}</span>
                </div>
                <p style="font-size:0.875rem;color:var(--hm-text-secondary)">${escapeHtml(ev.text)}</p>
              </li>
            `
              )
              .join('')}
          </ol>
        </section>
      </div>
    `;
  }

  // =========================================================================
  // JORNADA 1B · ESTOQUE (BUSCA, FILTROS, DETALHE E HISTÓRICO)
  // =========================================================================
  function renderInventory() {
    const simulated = renderSimulatedState('Estoque', 'Cadastrar primeira aquisição', 'aquisicao-nova');
    if (simulated) return simulated;

    const physicalCount = state.inventory.filter((i) => i.physicalInStock).length;
    const availableCount = state.inventory.filter((i) => i.availableForSale).length;
    const reservedCount = state.inventory.filter((i) => i.status === 'Reservado').length;
    const maintenanceCount = state.inventory.filter((i) => i.status === 'Em manutenção').length;
    const pendingCostCount = state.inventory.filter((i) => i.costCents === null).length;

    const query = state.invSearch.trim().toLowerCase();
    const filtered = state.inventory.filter((it) => {
      if (query) {
        const hay = `${it.sku} ${it.title} ${it.brand} ${it.model} ${it.category} ${it.originSummary}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      if (state.invStatus !== 'Todos' && it.status !== state.invStatus) return false;
      if (state.invCondition !== 'Todas' && it.condition !== state.invCondition) return false;
      if (state.invCategory !== 'Todas' && it.category !== state.invCategory) return false;
      if (state.invOrigin !== 'Todas' && it.acquisitionId !== state.invOrigin) return false;
      if (state.invAge !== 'Todas') {
        if (state.invAge === '0-15' && it.ageDays > 15) return false;
        if (state.invAge === '16-30' && (it.ageDays < 16 || it.ageDays > 30)) return false;
        if (state.invAge === '31-45' && (it.ageDays < 31 || it.ageDays > 45)) return false;
        if (state.invAge === '46+' && it.ageDays < 46) return false;
      }
      return true;
    });

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Estoque de unidades</h1>
            <p class="hm-page-desc">Estoque físico e disponível são sempre contados separadamente. Itens reservados saem do disponível, mas permanecem no físico (RF-02).</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-primary" data-nav="aquisicao-nova">Nova aquisição</button>
          </div>
        </div>

        <section class="hm-kpi-grid" aria-label="Contadores de estoque">
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Estoque físico total</span>
            <span class="hm-kpi-value">${numFormatter.format(physicalCount)} un.</span>
            <span class="hm-kpi-foot">Inclui disponível, reservado, manutenção e devolvido</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Disponível para venda</span>
            <span class="hm-kpi-value hm-kpi-value-gain">${numFormatter.format(availableCount)} un.</span>
            <span class="hm-kpi-foot">Exclui ${reservedCount} reservado(s) e ${maintenanceCount} em manutenção</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Custo pendente / desconhecido</span>
            <span class="hm-kpi-value hm-kpi-value-attention">${numFormatter.format(pendingCostCount)} un.</span>
            <span class="hm-kpi-foot">Sinalizados explicitamente (D-04 / D-07 / CA-14)</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Filtro atual</span>
            <span class="hm-kpi-value">${numFormatter.format(filtered.length)} de ${numFormatter.format(state.inventory.length)}</span>
            <span class="hm-kpi-foot">Unidades exibidas na lista abaixo</span>
          </div>
        </section>

        <section class="hm-panel" aria-label="Busca e filtros de estoque">
          <div class="hm-filter-bar">
            <div class="hm-field" style="flex:2 1 220px">
              <label class="hm-label" for="inv-search">Buscar por modelo, marca, categoria ou SKU</label>
              <input id="inv-search" type="search" autocomplete="off" class="hm-input" value="${escapeHtml(state.invSearch)}" placeholder="Ex.: RTX, HM-GPU, Ryzen, Fonte…" data-inv-filter="search">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="inv-status">Situação</label>
              <select id="inv-status" class="hm-select" data-inv-filter="status">
                ${['Todos', 'Disponível', 'Reservado', 'Em manutenção', 'Devolvido para avaliação', 'Vendido']
                  .map((s) => `<option value="${s}" ${state.invStatus === s ? 'selected' : ''}>${s}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="hm-field">
              <label class="hm-label" for="inv-cat">Categoria</label>
              <select id="inv-cat" class="hm-select" data-inv-filter="category">
                ${['Todas', 'GPU', 'CPU', 'Fonte', 'SSD / RAM', 'Placa-mãe']
                  .map((c) => `<option value="${c}" ${state.invCategory === c ? 'selected' : ''}>${c}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="hm-field">
              <label class="hm-label" for="inv-age">Faixa de idade (D-08)</label>
              <select id="inv-age" class="hm-select" data-inv-filter="age">
                <option value="Todas" ${state.invAge === 'Todas' ? 'selected' : ''}>Todas as idades</option>
                <option value="0-15" ${state.invAge === '0-15' ? 'selected' : ''}>0–15 dias (Saudável)</option>
                <option value="16-30" ${state.invAge === '16-30' ? 'selected' : ''}>16–30 dias (Atenção)</option>
                <option value="31-45" ${state.invAge === '31-45' ? 'selected' : ''}>31–45 dias (Parado)</option>
                <option value="46+" ${state.invAge === '46+' ? 'selected' : ''}>46+ dias (Crítico)</option>
              </select>
            </div>
            <div class="hm-field">
              <label class="hm-label" for="inv-origin">Lote de origem</label>
              <select id="inv-origin" class="hm-select" data-inv-filter="origin">
                <option value="Todas" ${state.invOrigin === 'Todas' ? 'selected' : ''}>Todas as origens</option>
                ${state.acquisitions
                  .map((a) => `<option value="${a.id}" ${state.invOrigin === a.id ? 'selected' : ''}>${escapeHtml(a.id)}</option>`)
                  .join('')}
              </select>
            </div>
            <button type="button" class="hm-btn hm-btn-subtle" data-inv-clear>Limpar filtros</button>
          </div>
        </section>

        <section class="hm-panel" aria-labelledby="estoque-lista-titulo">
          <div class="hm-section-head">
            <h2 id="estoque-lista-titulo" class="hm-section-title">Itens cadastrados (${filtered.length})</h2>
            <span class="hm-section-meta">Status sempre com texto e símbolo · acesso direto à origem e ao histórico</span>
          </div>

          ${
            filtered.length === 0
              ? `
            <div class="hm-panel-subtle">
              <p>Nenhum item encontrado com os filtros informados.</p>
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" style="margin-top:0.5rem" data-inv-clear>Limpar filtros</button>
            </div>
          `
              : `
            <div class="hm-desktop-table hm-table-wrap">
              <table class="hm-table">
                <thead>
                  <tr>
                    <th>SKU / Modelo</th>
                    <th>Situação</th>
                    <th>Idade</th>
                    <th class="hm-num">Custo atribuído</th>
                    <th class="hm-num">Preço anunciado</th>
                    <th>Origem</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered
                    .map(
                      (it) => `
                    <tr>
                      <td>
                        <strong>${escapeHtml(it.title)}</strong>
                        <div class="hm-hint"><span translate="no">${escapeHtml(it.sku)}</span> · ${escapeHtml(it.category)} · ${escapeHtml(it.condition)}</div>
                      </td>
                      <td>${badgeHtml(it.status, it.statusTone, statusSymbol(it.statusTone))}</td>
                      <td>
                        <span class="hm-num">${it.ageDays} d</span>
                        <div class="hm-hint">${escapeHtml(it.ageTier)}</div>
                      </td>
                      <td class="hm-num">
                        ${formatBRL(it.costCents)}
                        <div class="hm-hint">${it.costCents === null ? 'Pendente / desconhecido' : 'Atribuído'}</div>
                      </td>
                      <td class="hm-num">${formatBRL(it.announcedPriceCents)}</td>
                      <td>
                        <button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(it.acquisitionId)}">${escapeHtml(it.acquisitionId)}</button>
                      </td>
                      <td>
                        <button type="button" class="hm-link-btn" data-open-item="${escapeHtml(it.id)}">Detalhe</button>
                      </td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>

            <div class="hm-mobile-cards">
              ${filtered
                .map(
                  (it) => `
                <article class="hm-record-card">
                  <div class="hm-record-head">
                    <div class="hm-min-w-0">
                      <strong class="hm-record-title">${escapeHtml(it.title)}</strong>
                      <p class="hm-record-sub"><span translate="no">${escapeHtml(it.sku)}</span> · ${escapeHtml(it.category)} · ${escapeHtml(it.condition)}</p>
                    </div>
                    ${badgeHtml(it.status, it.statusTone, statusSymbol(it.statusTone))}
                  </div>
                  <dl class="hm-dl-grid">
                    <div><dt>Custo atribuído</dt><dd class="hm-num">${formatBRL(it.costCents)}</dd></div>
                    <div><dt>Preço anunciado</dt><dd class="hm-num">${formatBRL(it.announcedPriceCents)}</dd></div>
                    <div><dt>Idade em estoque</dt><dd class="hm-num">${it.ageDays} d (${escapeHtml(it.ageTier.split(' ')[0])})</dd></div>
                    <div><dt>Origem</dt><dd>${escapeHtml(it.originSummary)}</dd></div>
                  </dl>
                  <div class="hm-actions-row">
                    <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-open-item="${escapeHtml(it.id)}">Detalhe e histórico</button>
                    <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-open-acq="${escapeHtml(it.acquisitionId)}">Abrir origem (${escapeHtml(it.acquisitionId)})</button>
                  </div>
                </article>
              `
                )
                .join('')}
            </div>
          `
          }
        </section>
      </div>
    `;
  }

  function renderItemDetail() {
    const simulated = renderSimulatedState('Detalhe do item', 'Voltar ao estoque', 'estoque');
    if (simulated) return simulated;

    const item = state.inventory.find((i) => i.id === state.routeParam) || state.inventory[0];

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <div class="hm-actions-row" style="margin-bottom:0.35rem">
              ${badgeHtml(item.status, item.statusTone, statusSymbol(item.statusTone))}
              <span class="hm-hint" translate="no">${escapeHtml(item.sku)}</span>
              <span class="hm-hint">· ${escapeHtml(item.ageTier)} (${item.ageDays} dias)</span>
            </div>
            <h1 class="hm-page-title">${escapeHtml(item.title)}</h1>
            <p class="hm-page-desc">Origem: ${escapeHtml(item.originSummary)} · Condição: ${escapeHtml(item.condition)}</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="estoque">Voltar ao estoque</button>
            <button type="button" class="hm-btn hm-btn-subtle" data-open-acq="${escapeHtml(item.acquisitionId)}">Abrir lote de origem</button>
            ${
              item.availableForSale
                ? `<button type="button" class="hm-btn hm-btn-primary" data-sell-item="${escapeHtml(item.id)}">Vender ou reservar</button>`
                : ''
            }
          </div>
        </div>

        <section class="hm-kpi-grid" aria-label="Valores do item">
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Custo atribuído</span>
            <span class="hm-kpi-value">${formatBRL(item.costCents)}</span>
            <span class="hm-kpi-foot">${escapeHtml(item.costNote)}</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Preço anunciado (referência)</span>
            <span class="hm-kpi-value">${formatBRL(item.announcedPriceCents)}</span>
            <span class="hm-kpi-foot">Alterar anúncio registra histórico e não altera lucro realizado (CA-03).</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Mínimo e liquidação estimada</span>
            <span class="hm-kpi-value">${formatBRL(item.estimatedLiquidationCents)}</span>
            <span class="hm-kpi-foot">Preço mínimo: ${formatBRL(item.minPriceCents)}</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Manutenção e inspeção (D-05)</span>
            <span class="hm-kpi-value">${formatBRL(item.maintenanceCostCents)}</span>
            <span class="hm-kpi-foot">Abertura física: ${escapeHtml(item.openedPhysically)}</span>
          </div>
        </section>

        <div class="hm-two-col">
          <section class="hm-panel" aria-labelledby="item-spec-titulo">
            <h2 id="item-spec-titulo" class="hm-section-title" style="margin-bottom:0.65rem">Inspeção, avarias e ajuste de anúncio</h2>
            <p class="hm-page-desc" style="margin-bottom:0.85rem"><strong>Avarias e observações:</strong> ${escapeHtml(item.defects)}</p>

            <form id="item-price-form" data-item-price-id="${escapeHtml(item.id)}" class="hm-panel-subtle">
              <div class="hm-field">
                <label class="hm-label" for="new-announced-price">Simular alteração de preço anunciado (R$)</label>
                <div class="hm-actions-row">
                  <input id="new-announced-price" name="price" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" style="flex:1;min-width:140px" value="${escapeHtml(centsToInput(item.announcedPriceCents))}" placeholder="Ex.: 1100,00…">
                  <button type="submit" class="hm-btn hm-btn-primary">Atualizar anúncio</button>
                </div>
                <span class="hm-hint">Grava novo evento no histórico de preços desta sessão sem alterar resultados realizados.</span>
              </div>
            </form>

            <div class="hm-actions-row" style="margin-top:0.85rem">
              <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-future-feature="Fotos privadas de evidência" data-future-stage="EST-04 (D-16)" data-future-desc="Upload privado com limites de retenção e acesso restrito por empresa será validado em EST-04 conforme D-16.">Anexar foto privada (EST-04)</button>
              <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-future-feature="Registro de garantia" data-future-stage="GAR-01 (D-12)" data-future-desc="Cadastro manual de termos e alertas de vencimento de garantia será entregue em GAR-01.">Garantia (GAR-01)</button>
            </div>
          </section>

          <section class="hm-panel" aria-labelledby="item-price-hist-titulo">
            <h2 id="item-price-hist-titulo" class="hm-section-title" style="margin-bottom:0.65rem">Histórico de preços anunciados</h2>
            ${
              item.priceHistory.length === 0
                ? `<p class="hm-hint">Nenhum preço anunciado registrado ainda para esta unidade.</p>`
                : `
              <ol class="hm-timeline">
                ${item.priceHistory
                  .map(
                    (ph) => `
                  <li class="hm-timeline-item">
                    <div class="hm-record-head">
                      <strong class="hm-num">${formatBRL(ph.priceCents)}</strong>
                      <span class="hm-hint hm-num">${escapeHtml(ph.date)}</span>
                    </div>
                    <p class="hm-hint">${escapeHtml(ph.reason)}</p>
                  </li>
                `
                  )
                  .join('')}
              </ol>
            `
            }
          </section>
        </div>

        <section class="hm-panel" aria-labelledby="item-mov-titulo">
          <h2 id="item-mov-titulo" class="hm-section-title" style="margin-bottom:0.75rem">Histórico de movimentações e eventos</h2>
          <ol class="hm-timeline">
            ${item.movements
              .map(
                (mv) => `
              <li class="hm-timeline-item">
                <div class="hm-record-head">
                  <strong>${escapeHtml(mv.type)}</strong>
                  <span class="hm-hint hm-num">${escapeHtml(mv.date)}</span>
                </div>
                <p style="font-size:0.875rem;color:var(--hm-text-secondary)">${escapeHtml(mv.detail)}</p>
              </li>
            `
              )
              .join('')}
          </ol>
        </section>
      </div>
    `;
  }

  // =========================================================================
  // JORNADA 2 · VENDAS E RESERVAS / SINAL
  // =========================================================================
  function renderSalesAndReservations() {
    const simulated = renderSimulatedState('Vendas e reservas', 'Registrar nova venda', 'venda-nova');
    if (simulated) return simulated;

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Vendas e reservas</h1>
            <p class="hm-page-desc">Distinção explícita entre venda concluída (competência), reserva com sinal (sem receita/lucro), caixa efetivo e valores a receber.</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav-sale-mode="reserva">Nova reserva</button>
            <button type="button" class="hm-btn hm-btn-primary" data-nav-sale-mode="venda">Nova venda</button>
          </div>
        </div>

        <div class="hm-two-col">
          <div class="hm-callout hm-callout-gain">
            <div class="hm-callout-title">Venda concluída (Competência ≠ Caixa · D-06)</div>
            <p>Lucro entra no mês da entrega/saída confirmada (marco proposto em D-06). Pagamentos efetivos entram no Caixa na sua própria data; saldo pendente fica em Recebíveis.</p>
          </div>
          <div class="hm-callout hm-callout-action">
            <div class="hm-callout-title">Reserva com sinal (NÃO é venda nem lucro · RF-04)</div>
            <p>O item é bloqueado como Reservado. O sinal entra no Caixa como entrada vinculada à reserva, reaproveitada na conversão em venda sem duplicar caixa.</p>
          </div>
        </div>

        <div class="hm-tabs" role="tablist" aria-label="Alternar entre vendas e reservas">
          <button type="button" role="tab" class="hm-tab" data-sales-tab="vendas" aria-selected="${state.salesTab === 'vendas'}">Vendas (${state.sales.length})</button>
          <button type="button" role="tab" class="hm-tab" data-sales-tab="reservas" aria-selected="${state.salesTab === 'reservas'}">Reservas e sinais (${state.reservations.length})</button>
        </div>

        ${
          state.salesTab === 'vendas'
            ? `
          <section class="hm-panel" aria-labelledby="vendas-lista-titulo">
            <div class="hm-section-head">
              <h2 id="vendas-lista-titulo" class="hm-section-title">Vendas de exemplo</h2>
              <span class="hm-section-meta">Campos separados: competência, caixa efetivo e recebível em aberto</span>
            </div>

            <div class="hm-desktop-table hm-table-wrap">
              <table class="hm-table">
                <thead>
                  <tr>
                    <th>Venda / Itens</th>
                    <th>Situação</th>
                    <th>Competência</th>
                    <th class="hm-num">Receita líquida</th>
                    <th class="hm-num">Pago (Caixa)</th>
                    <th class="hm-num">Recebível</th>
                    <th class="hm-num">Lucro</th>
                  </tr>
                </thead>
                <tbody>
                  ${state.sales
                    .map(
                      (s) => `
                    <tr>
                      <td>
                        <strong>${escapeHtml(s.title)}</strong>
                        <div class="hm-hint">${escapeHtml(s.id)} · ${escapeHtml(s.channel)} · ${escapeHtml(s.note)}</div>
                      </td>
                      <td>${badgeHtml(s.status, s.statusTone, statusSymbol(s.statusTone))}</td>
                      <td class="hm-num">${escapeHtml(s.competenceDate)}<div class="hm-hint">Caixa: ${escapeHtml(s.paidDate)}</div></td>
                      <td class="hm-num">${formatBRL(s.netRevenueCents)}<div class="hm-hint">Bruto ${formatBRL(s.grossCents)} · Taxa ${formatBRL(s.feesCents)}</div></td>
                      <td class="hm-num">${formatBRL(s.paidNowCents + s.reusedDepositCents)}</td>
                      <td class="hm-num">${formatBRL(s.receivableCents)}<div class="hm-hint">${escapeHtml(s.receivableDue)}</div></td>
                      <td class="hm-num" style="font-weight:700">${formatBRL(s.profitCents)}</td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>

            <div class="hm-mobile-cards">
              ${state.sales
                .map(
                  (s) => `
                <article class="hm-record-card">
                  <div class="hm-record-head">
                    <div>
                      <strong class="hm-record-title">${escapeHtml(s.title)}</strong>
                      <p class="hm-record-sub">${escapeHtml(s.id)} · Competência: ${escapeHtml(s.competenceDate)}</p>
                    </div>
                    ${badgeHtml(s.status, s.statusTone, statusSymbol(s.statusTone))}
                  </div>
                  <dl class="hm-dl-grid">
                    <div><dt>Receita líquida</dt><dd class="hm-num">${formatBRL(s.netRevenueCents)}</dd></div>
                    <div><dt>Pago no caixa</dt><dd class="hm-num">${formatBRL(s.paidNowCents + s.reusedDepositCents)} (${escapeHtml(s.paidDate)})</dd></div>
                    <div><dt>Recebível em aberto</dt><dd class="hm-num">${formatBRL(s.receivableCents)}</dd></div>
                    <div><dt>Lucro reconhecido</dt><dd class="hm-num">${formatBRL(s.profitCents)}</dd></div>
                  </dl>
                  <p class="hm-hint">${escapeHtml(s.note)}</p>
                </article>
              `
                )
                .join('')}
            </div>
          </section>
        `
            : `
          <section class="hm-panel" aria-labelledby="reservas-lista-titulo">
            <div class="hm-section-head">
              <h2 id="reservas-lista-titulo" class="hm-section-title">Reservas ativas e expiradas</h2>
              <span class="hm-section-meta">Converter reaproveita o sinal sem duplicar caixa; cancelar exige decisão sobre o sinal</span>
            </div>
            <div class="hm-mobile-cards" style="display:flex">
              ${state.reservations
                .map(
                  (r) => `
                <article class="hm-record-card">
                  <div class="hm-record-head">
                    <div>
                      <strong class="hm-record-title">${escapeHtml(r.id)} · ${escapeHtml(r.itemTitle)}</strong>
                      <p class="hm-record-sub">${escapeHtml(r.customer)} · Criada em ${escapeHtml(r.createdDate)} · Validade ${escapeHtml(r.expiresDate)}</p>
                    </div>
                    ${badgeHtml(r.status, r.statusTone, statusSymbol(r.statusTone))}
                  </div>
                  <dl class="hm-dl-grid">
                    <div><dt>Valor combinado</dt><dd class="hm-num">${formatBRL(r.agreedTotalCents)}</dd></div>
                    <div><dt>Sinal recebido (Caixa)</dt><dd class="hm-num">${formatBRL(r.depositCents)} em ${escapeHtml(r.depositDate)}</dd></div>
                    <div><dt>Saldo na entrega</dt><dd class="hm-num">${formatBRL(r.balanceCents)}</dd></div>
                    <div><dt>Receita / lucro reconhecidos</dt><dd>R$ 0,00 (ainda é reserva)</dd></div>
                  </dl>
                  <p class="hm-hint">${escapeHtml(r.notes)}</p>
                  <div class="hm-actions-row">
                    <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" data-convert-res="${escapeHtml(r.id)}">Converter em venda (reaproveitar sinal)</button>
                    <button type="button" class="hm-btn hm-btn-danger hm-btn-sm" data-cancel-res="${escapeHtml(r.id)}">Cancelar / tratar sinal</button>
                  </div>
                </article>
              `
                )
                .join('')}
            </div>
          </section>
        `
        }
      </div>
    `;
  }

  function renderSaleWizard() {
    const simulated = renderSimulatedState('Nova venda ou reserva', 'Voltar para vendas', 'vendas');
    if (simulated) return simulated;

    const w = state.saleWizard;
    const isRes = w.mode === 'reserva';
    const selectableItems = state.inventory.filter(
      (i) => i.availableForSale || i.id === w.itemId
    );
    const selectedItem = state.inventory.find((i) => i.id === w.itemId) || selectableItems[0];

    const grossCents = parseReaisToCents(w.grossReais) || 0;
    const discountCents = parseReaisToCents(w.discountReais) || 0;
    const feesCents = parseReaisToCents(w.feesReais) || 0;
    const buyerNetCents = Math.max(0, grossCents - discountCents);
    const netRevenueCents = Math.max(0, buyerNetCents - feesCents);
    const paidNowCents = parseReaisToCents(w.paidNowReais) || 0;
    const reusedCents = isRes ? 0 : w.reusedDepositCents || 0;
    const receivableOrBalanceCents = Math.max(0, buyerNetCents - paidNowCents - reusedCents);

    const steps = [
      { n: 1, label: 'Tipo e item' },
      { n: 2, label: 'Valores, pagamento e recebível' },
      { n: 3, label: 'Revisão de impactos' },
    ];

    let stepHtml = '';
    if (w.step === 1) {
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" style="margin-bottom:0.75rem">1. Tipo de negociação e unidade</h2>
          <div class="hm-actions-row" style="margin-bottom:0.9rem" role="group" aria-label="Tipo de operação">
            <button type="button" class="hm-tab" data-sale-mode="venda" aria-pressed="${!isRes}">Venda concluída (competência)</button>
            <button type="button" class="hm-tab" data-sale-mode="reserva" aria-pressed="${isRes}">Reserva com sinal (sem lucro ainda)</button>
          </div>

          ${
            w.fromReservationId
              ? `
            <div class="hm-callout hm-callout-gain" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Convertendo reserva ${escapeHtml(w.fromReservationId)}</div>
              <p>O sinal já recebido de ${formatBRL(w.reusedDepositCents)} será vinculado a esta venda sem criar nova entrada de caixa (CA-06).</p>
            </div>
          `
              : ''
          }

          <div class="hm-form-grid">
            <div class="hm-field">
              <label class="hm-label" for="sale-item">Item em estoque</label>
              <select id="sale-item" class="hm-select" data-sale-field="itemId">
                ${selectableItems
                  .map(
                    (it) => `<option value="${it.id}" ${it.id === w.itemId ? 'selected' : ''}>${escapeHtml(it.sku)} — ${escapeHtml(it.model)} (${formatBRL(it.announcedPriceCents)})</option>`
                  )
                  .join('')}
              </select>
              <span class="hm-hint">Unidades já vendidas, trocadas ou descartadas ficam impedidas pelo domínio (RF-02).</span>
            </div>
            <div class="hm-field">
              <label class="hm-label" for="sale-customer">Comprador (opcional)</label>
              <input id="sale-customer" type="text" autocomplete="off" class="hm-input" value="${escapeHtml(w.customer)}" placeholder="Ex.: Comprador Exemplo…" data-sale-field="customer">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="sale-channel">Canal</label>
              <input id="sale-channel" type="text" autocomplete="off" class="hm-input" value="${escapeHtml(w.channel)}" placeholder="Ex.: WhatsApp, OLX, Retirada…" data-sale-field="channel">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="sale-date">${isRes ? 'Validade da reserva' : 'Data da entrega / competência (D-06)'}</label>
              <input id="sale-date" type="date" class="hm-input" value="${escapeHtml(isRes ? w.expiresDate : w.competenceDate)}" data-sale-field="${isRes ? 'expiresDate' : 'competenceDate'}">
            </div>
          </div>

          <div class="hm-actions-row" style="margin-top:1rem;justify-content:flex-end">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="vendas">Cancelar</button>
            <button type="button" class="hm-btn hm-btn-primary" data-sale-step="2">Avançar para valores e pagamento</button>
          </div>
        </section>
      `;
    } else if (w.step === 2) {
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" style="margin-bottom:0.75rem">2. Valores, pagamento efetivo e recebível</h2>
          <div class="hm-form-grid">
            <div class="hm-field">
              <label class="hm-label" for="sale-gross">${isRes ? 'Valor combinado da reserva (R$)' : 'Valor bruto da venda (R$)'}</label>
              <input id="sale-gross" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.grossReais)}" data-sale-field="grossReais">
            </div>
            ${
              isRes
                ? ''
                : `
              <div class="hm-field">
                <label class="hm-label" for="sale-discount">Desconto concedido (R$)</label>
                <input id="sale-discount" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.discountReais)}" data-sale-field="discountReais">
              </div>
              <div class="hm-field">
                <label class="hm-label" for="sale-fees">Taxas / frete suportado pelo negócio (D-05 · R$)</label>
                <input id="sale-fees" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.feesReais)}" data-sale-field="feesReais">
                <span class="hm-hint">Deduzido uma única vez da receita líquida.</span>
              </div>
            `
            }
          </div>

          <fieldset class="hm-fieldset" style="margin-top:1rem">
            <legend>${isRes ? 'Sinal (Caixa) e saldo pendente da reserva' : 'Pagamento efetivo (Caixa) e Recebível (campos próprios)'}</legend>
            <div class="hm-form-grid">
              <div class="hm-field">
                <label class="hm-label" for="sale-paid">${isRes ? 'Sinal recebido agora (entra no Caixa · R$)' : 'Pagamento recebido agora (entra no Caixa · R$)'}</label>
                <input id="sale-paid" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.paidNowReais)}" data-sale-field="paidNowReais">
              </div>
              <div class="hm-field">
                <label class="hm-label" for="sale-cash-date">Data efetiva do recebimento (Caixa)</label>
                <input id="sale-cash-date" type="date" class="hm-input" value="${escapeHtml(w.cashDate)}" data-sale-field="cashDate">
              </div>
              <div class="hm-field">
                <label class="hm-label" for="sale-method">Forma de pagamento</label>
                <select id="sale-method" class="hm-select" data-sale-field="paymentMethod">
                  ${['PIX', 'Dinheiro', 'Cartão de débito', 'Cartão de crédito', 'Transferência']
                    .map((m) => `<option value="${m}" ${w.paymentMethod === m ? 'selected' : ''}>${m}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="hm-field">
                <label class="hm-label" for="sale-receivable-due">${isRes ? 'Saldo a combinar na retirada' : 'Vencimento do recebível em aberto'}</label>
                <input id="sale-receivable-due" type="date" class="hm-input" value="${escapeHtml(w.receivableDue)}" data-sale-field="receivableDue">
                <span class="hm-hint">
                  ${isRes ? 'Saldo restante da reserva:' : 'Valor a receber calculado:'}
                  <strong class="hm-num">${formatBRL(receivableOrBalanceCents)}</strong>
                  ${reusedCents > 0 ? ` (já abatendo sinal de ${formatBRL(reusedCents)})` : ''}
                </span>
              </div>
            </div>
          </fieldset>

          <div class="hm-actions-row" style="margin-top:1rem;justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-sale-step="1">Voltar ao item</button>
            <button type="button" class="hm-btn hm-btn-primary" data-sale-step="3">Revisar impactos</button>
          </div>
        </section>
      `;
    } else {
      const itemCost = selectedItem ? selectedItem.costCents : null;
      const estimatedProfit = !isRes && itemCost !== null ? netRevenueCents - itemCost : null;
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" style="margin-bottom:0.75rem">3. Revisão antes de confirmar</h2>
          <p class="hm-page-desc" style="margin-bottom:0.85rem">
            Item: <strong>${escapeHtml(selectedItem ? selectedItem.title : 'Item selecionado')}</strong> ·
            Tipo: ${badgeHtml(isRes ? 'Reserva com sinal' : 'Venda concluída', isRes ? 'action' : 'gain', isRes ? '●' : '✓')}
          </p>

          <div class="hm-kpi-grid" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">1. Efeito no estoque</p>
              <p class="hm-record-title">${isRes ? 'Item passa para Reservado' : 'Item passa para Vendido'}</p>
              <p class="hm-hint">${isRes ? 'Sai de disponível, permanece no físico.' : 'Saída definitiva; bloqueia nova venda.'}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">2. Competência e lucro</p>
              <p class="hm-kpi-value hm-num">${isRes ? 'R$ 0,00 (não reconhece)' : formatBRL(netRevenueCents)}</p>
              <p class="hm-hint">${isRes ? 'Reserva nunca entra como receita/lucro.' : `Lucro ilustrativo: ${formatBRL(estimatedProfit)} · Competência ${escapeHtml(w.competenceDate)}`}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">3. Caixa efetivo agora</p>
              <p class="hm-kpi-value hm-kpi-value-gain hm-num">${formatBRL(paidNowCents)}</p>
              <p class="hm-hint">Data do caixa: ${escapeHtml(w.cashDate)} · ${escapeHtml(w.paymentMethod)}${reusedCents > 0 ? ` · Sinal prévio ${formatBRL(reusedCents)} não duplicado` : ''}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">4. ${isRes ? 'Saldo da reserva' : 'Recebível em aberto'}</p>
              <p class="hm-kpi-value hm-num">${formatBRL(receivableOrBalanceCents)}</p>
              <p class="hm-hint">${receivableOrBalanceCents === 0 ? 'Quitado integralmente.' : `Previsto para ${escapeHtml(w.receivableDue)}. Pagamento futuro não duplica receita.`}</p>
            </div>
          </div>

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-sale-step="2">Voltar aos valores</button>
            <button type="button" class="hm-btn hm-btn-primary" data-sale-confirm>${isRes ? 'Confirmar reserva (simulação)' : 'Confirmar venda (simulação)'}</button>
          </div>
        </section>
      `;
    }

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">${isRes ? 'Nova reserva com sinal' : 'Nova venda'}</h1>
            <p class="hm-page-desc">Separa claramente competência da entrega, caixa efetivo e saldo a receber (RF-04 / RF-05 / D-06).</p>
          </div>
          <button type="button" class="hm-btn hm-btn-subtle" data-nav="vendas">Voltar para vendas</button>
        </div>

        <ol class="hm-stepper" aria-label="Etapas da negociação">
          ${steps
            .map((s) => {
              const cls = s.n === w.step ? 'hm-step-active' : s.n < w.step ? 'hm-step-done' : '';
              return `
                <li>
                  <button type="button" class="hm-step hm-step-btn ${cls}" data-sale-step="${s.n}" ${s.n === w.step ? 'aria-current="step"' : ''}>
                    <span class="hm-step-num">${s.n}</span>
                    <span>${escapeHtml(s.label)}</span>
                  </button>
                </li>
              `;
            })
            .join('')}
        </ol>

        ${stepHtml}
      </div>
    `;
  }

  // =========================================================================
  // JORNADA 3 · TROCAS (1:1 E MÚLTIPLA GPU+FONTE POR GPU+FONTE+R$550 · D-07)
  // =========================================================================
  function renderTrades() {
    const simulated = renderSimulatedState('Trocas e rastreabilidade', 'Registrar nova troca', 'troca-nova');
    if (simulated) return simulated;

    const activeTrade = state.trades.find((t) => t.id === state.selectedTradeId) || state.trades[0];
    const sumReceivedAgreed = activeTrade.received.reduce((acc, r) => acc + (r.agreedValueCents || 0), 0);
    const totalDeliveredCost = activeTrade.delivered.reduce((acc, d) => acc + (d.costCents || 0), 0);

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Trocas e rastreabilidade de origem</h1>
            <p class="hm-page-desc">Compare o cenário 1:1 (regra confirmada em D-07) e a troca múltipla (GPU + fonte por GPU + fonte + R$ 550), com rastreio da aquisição até a revenda.</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-primary" data-nav="troca-nova">Nova troca</button>
          </div>
        </div>

        <div class="hm-tabs" role="tablist" aria-label="Exemplos de trocas">
          ${state.trades
            .map(
              (t) => `
            <button type="button" role="tab" class="hm-tab" data-select-trade="${escapeHtml(t.id)}" aria-selected="${activeTrade.id === t.id}">
              ${escapeHtml(t.kind === '1:1' ? 'Exemplo 1:1 (confirmado)' : 'Exemplo múltiplo · GPU + Fonte + R$ 550 (D-07)')}
            </button>
          `
            )
            .join('')}
        </div>

        ${
          activeTrade.kind === 'multipla'
            ? `
          <div class="hm-callout hm-callout-attention">
            <div class="hm-callout-title">Decisão D-07 pendente para trocas múltiplas — regra NÃO assumida neste protótipo</div>
            <p>Quando mais de uma unidade entra na troca (GPU + fonte por GPU + fonte + R$ 550,00), o rateio do custo de origem, a divisão da volta e o reconhecimento do lucro em revendas de meses diferentes dependem da aprovação de Cássio em D-07. O protótipo exibe os valores acordados e o caixa da volta sem calcular nem assumir fórmula de lucro intermediário.</p>
          </div>
        `
            : `
          <div class="hm-callout hm-callout-gain">
            <div class="hm-callout-title">Troca 1:1 confirmada em D-07 (CA-51)</div>
            <p>A volta recebida abate a recuperação de capital na data efetiva. O lucro entra uma única vez no mês da revenda da unidade recebida.</p>
          </div>
        `
        }

        <section class="hm-panel" aria-labelledby="trade-detalhe-titulo">
          <div class="hm-section-head">
            <div>
              <h2 id="trade-detalhe-titulo" class="hm-section-title">${escapeHtml(activeTrade.title)}</h2>
              <p class="hm-section-meta">${escapeHtml(activeTrade.id)} · Data: ${escapeHtml(activeTrade.date)} · ${escapeHtml(activeTrade.counterparty)}</p>
            </div>
            ${badgeHtml(activeTrade.status, activeTrade.statusTone, statusSymbol(activeTrade.statusTone))}
          </div>

          <div class="hm-two-col" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <h3 class="hm-section-title" style="font-size:0.9rem;margin-bottom:0.5rem">Peças entregues (saída)</h3>
              <ul class="hm-timeline">
                ${activeTrade.delivered
                  .map(
                    (d) => `
                  <li class="hm-timeline-item">
                    <strong>${escapeHtml(d.name)}</strong>
                    <span class="hm-hint"><span translate="no">${escapeHtml(d.sku)}</span> · Origem: ${escapeHtml(d.origin)} · Custo atribuído: ${formatBRL(d.costCents)}</span>
                  </li>
                `
                  )
                  .join('')}
              </ul>
              <p class="hm-hint" style="margin-top:0.5rem">Custo combinado entregue: <strong class="hm-num">${formatBRL(totalDeliveredCost)}</strong></p>
            </div>

            <div class="hm-panel-subtle">
              <h3 class="hm-section-title" style="font-size:0.9rem;margin-bottom:0.5rem">Peças recebidas (entrada) + volta</h3>
              <ul class="hm-timeline">
                ${activeTrade.received
                  .map(
                    (r) => `
                  <li class="hm-timeline-item" style="border-left-color:var(--hm-gain)">
                    <strong>${escapeHtml(r.name)}</strong>
                    <span class="hm-hint"><span translate="no">${escapeHtml(r.sku)}</span> · ${escapeHtml(r.condition)} · Valor acordado: ${formatBRL(r.agreedValueCents)}</span>
                    <span class="hm-hint">Situação atual: ${escapeHtml(r.currentStatus)}</span>
                  </li>
                `
                  )
                  .join('')}
              </ul>
              <p class="hm-hint" style="margin-top:0.5rem">
                Volta ${escapeHtml(activeTrade.bootDirection)}: <strong class="hm-num">${formatBRL(activeTrade.bootCents)}</strong> (Caixa em ${escapeHtml(activeTrade.bootCashDate)}) ·
                Conferência de contrapartida acordada: <strong class="hm-num">${formatBRL(sumReceivedAgreed + activeTrade.bootCents)}</strong>
              </p>
            </div>
          </div>

          <div class="hm-kpi-grid" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Efeito no Caixa (somente volta)</p>
              <p class="hm-kpi-value hm-kpi-value-gain hm-num">+${formatBRL(activeTrade.bootCents)}</p>
              <p class="hm-hint">${escapeHtml(activeTrade.cashImpactText)}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Rateio entre unidades recebidas</p>
              <p class="hm-kpi-value ${activeTrade.kind === 'multipla' ? 'hm-kpi-value-attention' : ''}">${activeTrade.kind === 'multipla' ? 'Pendente (D-07)' : '100% na peça'}</p>
              <p class="hm-hint">${activeTrade.kind === 'multipla' ? 'Não calculado nem presumido antes da decisão D-07.' : 'Origem integralmente herdada pela unidade recebida.'}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Reconhecimento de lucro</p>
              <p class="hm-kpi-value ${activeTrade.kind === 'multipla' ? 'hm-kpi-value-attention' : ''}">${activeTrade.kind === 'multipla' ? 'Pendente (D-07)' : 'No mês da revenda'}</p>
              <p class="hm-hint">${escapeHtml(activeTrade.profitRuleText)}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Lote de origem preservado</p>
              <p class="hm-record-title">${escapeHtml(activeTrade.originBatchId)}</p>
              <button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(activeTrade.originBatchId)}">Abrir aquisição de origem</button>
            </div>
          </div>

          <h3 class="hm-section-title" style="font-size:0.95rem;margin-bottom:0.65rem">Rastreabilidade: origem → troca → revenda</h3>
          <div class="hm-lineage-flow">
            ${activeTrade.resaleTrace
              .map(
                (node, i) => `
              ${i > 0 ? '<div class="hm-lineage-connector" aria-hidden="true">Vínculo de origem preservado</div>' : ''}
              <div class="hm-lineage-node">
                <div class="hm-record-head">
                  <strong>${escapeHtml(node.label)}</strong>
                  ${badgeHtml(node.step, i === activeTrade.resaleTrace.length - 1 ? 'action' : 'neutral')}
                </div>
                <p class="hm-hint" style="color:var(--hm-text-secondary)">${escapeHtml(node.detail)}</p>
              </div>
            `
              )
              .join('')}
          </div>
        </section>
      </div>
    `;
  }

  function renderTradeWizard() {
    const simulated = renderSimulatedState('Nova troca', 'Voltar para trocas', 'trocas');
    if (simulated) return simulated;

    const w = state.tradeWizard;
    const isMultipleReceived = w.received.length > 1;
    const deliveredCostSum = w.delivered.reduce((acc, d) => acc + (d.costCents || 0), 0);
    const receivedAgreedSum = w.received.reduce((acc, r) => acc + (parseReaisToCents(r.agreedReais) || 0), 0);
    const bootCents = w.bootDirection === 'nenhuma' ? 0 : parseReaisToCents(w.bootReais) || 0;
    const signedCashBoot = w.bootDirection === 'recebida' ? bootCents : w.bootDirection === 'paga' ? -bootCents : 0;

    const steps = [
      { n: 1, label: 'Peças entregues' },
      { n: 2, label: 'Peças recebidas e volta' },
      { n: 3, label: 'Conferência e revisão' },
    ];

    let stepHtml = '';
    if (w.step === 1) {
      stepHtml = `
        <section class="hm-panel">
          <div class="hm-section-head">
            <h2 class="hm-section-title">1. Peças entregues (saída do estoque)</h2>
            <div class="hm-actions-row">
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-trade-preset="1:1">Carregar exemplo 1:1</button>
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-trade-preset="multipla">Carregar GPU + Fonte → GPU + Fonte + R$ 550</button>
            </div>
          </div>

          <div class="hm-form-grid" style="margin-bottom:0.85rem">
            <div class="hm-field">
              <label class="hm-label" for="trade-date">Data da troca</label>
              <input id="trade-date" type="date" class="hm-input" value="${escapeHtml(w.date)}" data-trade-field="date">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="trade-cp">Contraparte (opcional)</label>
              <input id="trade-cp" type="text" autocomplete="off" class="hm-input" value="${escapeHtml(w.counterparty)}" data-trade-field="counterparty">
            </div>
          </div>

          <div class="hm-mobile-cards" style="display:flex;margin-bottom:0.85rem">
            ${w.delivered
              .map(
                (d, idx) => `
              <div class="hm-panel-subtle">
                <div class="hm-record-head">
                  <strong>${escapeHtml(d.name)}</strong>
                  ${badgeHtml(`Origem: ${d.origin}`, 'action', '●')}
                </div>
                <p class="hm-hint"><span translate="no">${escapeHtml(d.sku)}</span> · Custo atribuído: ${formatBRL(d.costCents)}</p>
              </div>
            `
              )
              .join('')}
          </div>

          <div class="hm-callout hm-callout-action" style="margin-bottom:0.85rem">
            <div class="hm-callout-title">Escopo de origem na primeira entrega (RF-06 / D-07 / D-22)</div>
            <p>Todas as peças entregues deste exemplo pertencem ao lote AQ-2026-04. Quando houver itens de lotes diferentes, a alocação por origem exigirá confirmação explícita sem atribuir 100% do mesmo ativo a mais de um lote.</p>
          </div>

          <div class="hm-actions-row" style="justify-content:flex-end">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="trocas">Cancelar</button>
            <button type="button" class="hm-btn hm-btn-primary" data-trade-step="2">Avançar para peças recebidas</button>
          </div>
        </section>
      `;
    } else if (w.step === 2) {
      stepHtml = `
        <section class="hm-panel">
          <div class="hm-section-head">
            <h2 class="hm-section-title">2. Peças recebidas e volta em dinheiro</h2>
            <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-trade-add-recv>Adicionar peça recebida</button>
          </div>

          <div class="hm-mobile-cards" style="display:flex;margin-bottom:0.9rem">
            ${w.received
              .map(
                (r, idx) => `
              <div class="hm-panel-subtle">
                <div class="hm-record-head" style="margin-bottom:0.45rem">
                  <strong>Peça recebida ${idx + 1}</strong>
                  ${w.received.length > 1 ? `<button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-trade-remove-recv="${idx}">Remover</button>` : ''}
                </div>
                <div class="hm-form-grid">
                  <div class="hm-field">
                    <label class="hm-label" for="trecv-name-${idx}">Descrição / modelo</label>
                    <input id="trecv-name-${idx}" type="text" class="hm-input" value="${escapeHtml(r.name)}" data-trecv-idx="${idx}" data-trecv-field="name">
                  </div>
                  <div class="hm-field">
                    <label class="hm-label" for="trecv-val-${idx}">Valor acordado de conferência (R$)</label>
                    <input id="trecv-val-${idx}" type="text" inputmode="decimal" class="hm-input hm-num" value="${escapeHtml(r.agreedReais)}" data-trecv-idx="${idx}" data-trecv-field="agreedReais">
                  </div>
                </div>
              </div>
            `
              )
              .join('')}
          </div>

          <fieldset class="hm-fieldset">
            <legend>Volta monetária e despesas da troca</legend>
            <div class="hm-form-grid">
              <div class="hm-field">
                <label class="hm-label" for="trade-boot-dir">Direção da volta</label>
                <select id="trade-boot-dir" class="hm-select" data-trade-field="bootDirection">
                  <option value="recebida" ${w.bootDirection === 'recebida' ? 'selected' : ''}>Volta recebida (entra no caixa)</option>
                  <option value="paga" ${w.bootDirection === 'paga' ? 'selected' : ''}>Volta paga (sai do caixa)</option>
                  <option value="nenhuma" ${w.bootDirection === 'nenhuma' ? 'selected' : ''}>Sem volta (R$ 0,00)</option>
                </select>
              </div>
              <div class="hm-field">
                <label class="hm-label" for="trade-boot-val">Valor da volta (R$)</label>
                <input id="trade-boot-val" type="text" inputmode="decimal" class="hm-input hm-num" value="${escapeHtml(w.bootReais)}" data-trade-field="bootReais" ${w.bootDirection === 'nenhuma' ? 'disabled' : ''}>
              </div>
              <div class="hm-field">
                <label class="hm-label" for="trade-boot-status">Situação da volta (D-07 / D-22)</label>
                <select id="trade-boot-status" class="hm-select" data-trade-field="bootStatus" ${w.bootDirection === 'nenhuma' ? 'disabled' : ''}>
                  <option value="recebida_hoje" ${w.bootStatus === 'recebida_hoje' ? 'selected' : ''}>Liquidada no caixa na data efetiva</option>
                  <option value="pendente" ${w.bootStatus === 'pendente' ? 'selected' : ''}>Pendente (valor a receber/pagar · D-07 pendente)</option>
                </select>
              </div>
              <div class="hm-field">
                <label class="hm-label" for="trade-exp">Despesas da troca (frete/taxa · D-05 · R$)</label>
                <input id="trade-exp" type="text" inputmode="decimal" class="hm-input hm-num" value="${escapeHtml(w.expensesReais)}" data-trade-field="expensesReais">
              </div>
            </div>
          </fieldset>

          <div class="hm-actions-row" style="margin-top:1rem;justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-trade-step="1">Voltar às entregues</button>
            <button type="button" class="hm-btn hm-btn-primary" data-trade-step="3">Revisar troca</button>
          </div>
        </section>
      `;
    } else {
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" style="margin-bottom:0.75rem">3. Conferência atômica e revisão antes de confirmar</h2>

          ${
            isMultipleReceived
              ? `
            <div class="hm-callout hm-callout-attention" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Troca com ${w.received.length} unidades recebidas — Decisão D-07 pendente</div>
              <p>O rateio do custo de origem (${formatBRL(deliveredCostSum)}) e da volta (${formatBRL(bootCents)}) entre as peças recebidas e o lucro em revendas de meses diferentes não são calculados nem assumidos neste protótipo.</p>
            </div>
          `
              : `
            <div class="hm-callout hm-callout-gain" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Troca 1:1 — regra confirmada em D-07</div>
              <p>A volta recebida abate a recuperação de capital na data efetiva; o lucro final entra uma única vez no mês da revenda da peça recebida.</p>
            </div>
          `
          }

          <div class="hm-kpi-grid" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Ativos entregues (custo)</p>
              <p class="hm-kpi-value hm-num">${formatBRL(deliveredCostSum)}</p>
              <p class="hm-hint">${w.delivered.length} peça(s) saem do estoque</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Conferência de contrapartida</p>
              <p class="hm-kpi-value hm-num">${formatBRL(receivedAgreedSum + (w.bootDirection === 'recebida' ? bootCents : 0))}</p>
              <p class="hm-hint">Recebidos (${formatBRL(receivedAgreedSum)}) + volta a receber</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Movimento de Caixa (só a volta)</p>
              <p class="hm-kpi-value hm-num">${w.bootStatus === 'pendente' ? 'R$ 0,00 (pendente)' : formatBRL(signedCashBoot)}</p>
              <p class="hm-hint">Nunca lança o valor total da troca no caixa.</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Rateio e lucro da troca</p>
              <p class="hm-kpi-value ${isMultipleReceived ? 'hm-kpi-value-attention' : ''}">${isMultipleReceived ? 'Pendente (D-07)' : 'Na revenda'}</p>
              <p class="hm-hint">Execução atômica: grava tudo ou nada (CA-10).</p>
            </div>
          </div>

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-trade-step="2">Voltar às recebidas</button>
            <button type="button" class="hm-btn hm-btn-primary" data-trade-confirm>Confirmar troca (simulação)</button>
          </div>
        </section>
      `;
    }

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Nova troca</h1>
            <p class="hm-page-desc">Negociação única com peças dos dois lados, volta monetária separada e rastreabilidade até a revenda (RF-06).</p>
          </div>
          <button type="button" class="hm-btn hm-btn-subtle" data-nav="trocas">Voltar para trocas</button>
        </div>

        <ol class="hm-stepper" aria-label="Etapas da troca">
          ${steps
            .map((s) => {
              const cls = s.n === w.step ? 'hm-step-active' : s.n < w.step ? 'hm-step-done' : '';
              return `
                <li>
                  <button type="button" class="hm-step hm-step-btn ${cls}" data-trade-step="${s.n}" ${s.n === w.step ? 'aria-current="step"' : ''}>
                    <span class="hm-step-num">${s.n}</span>
                    <span>${escapeHtml(s.label)}</span>
                  </button>
                </li>
              `;
            })
            .join('')}
        </ol>

        ${stepHtml}
      </div>
    `;
  }

  // =========================================================================
  // JORNADA 4 · IMPORTAÇÃO ASSISTIDA XLSX/CSV (RF-10)
  // =========================================================================
  function renderImportWizard() {
    const simulated = renderSimulatedState('Importar dados (XLSX/CSV)', 'Voltar ao dashboard', 'dashboard');
    if (simulated) return simulated;

    const steps = [
      { n: 1, label: 'Origem' },
      { n: 2, label: 'Mapeamento' },
      { n: 3, label: 'Prévia e correção' },
      { n: 4, label: 'Confirmação seletiva' },
      { n: 5, label: 'Resultado' },
    ];

    const selectedRows = state.importRows.filter((r) => r.selected && r.issueType !== 'duplicate_exact');
    const selectedPatrimony = state.patrimonySnapshots.filter((p) => p.include);

    let stepHtml = '';
    if (state.importStep === 1) {
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" style="margin-bottom:0.75rem">1. Seleção da origem e do tipo de importação</h2>
          <p class="hm-page-desc" style="margin-bottom:0.85rem">O arquivo original permanece intacto. Macros, fórmulas arbitrárias e conteúdo ativo nunca são executados (RF-10 / CA-34).</p>

          <fieldset class="hm-fieldset" style="margin-bottom:0.95rem">
            <legend>O que deseja importar?</legend>
            <div class="hm-actions-row">
              <label class="hm-check-label">
                <input type="radio" name="imp-mode" value="vendas" data-imp-mode ${state.importMode === 'vendas' ? 'checked' : ''}>
                <span>Vendas históricas (planilhas mensais XLSX/CSV)</span>
              </label>
              <label class="hm-check-label">
                <input type="radio" name="imp-mode" value="estoque" data-imp-mode ${state.importMode === 'estoque' ? 'checked' : ''}>
                <span>Estoque inicial (CSV / unidades ativas)</span>
              </label>
              <label class="hm-check-label">
                <input type="radio" name="imp-mode" value="patrimonio" data-imp-mode ${state.importMode === 'patrimonio' ? 'checked' : ''}>
                <span>Patrimônio histórico (opcional · D-17 / D-23)</span>
              </label>
            </div>
          </fieldset>

          <div class="hm-panel-subtle" style="margin-bottom:0.9rem">
            <p class="hm-label" style="margin-bottom:0.45rem">Arquivos sintéticos de demonstração (nenhuma planilha real é lida no protótipo)</p>
            <div class="hm-mobile-cards" style="display:flex">
              ${DATA.importSample.files
                .map((f) => {
                  const checked = state.importSelectedFiles.includes(f.id);
                  return `
                  <label class="hm-check-label hm-panel" style="padding:0.65rem 0.85rem;justify-content:flex-start;align-items:flex-start">
                    <input type="checkbox" data-imp-file="${f.id}" ${checked ? 'checked' : ''} style="margin-top:0.2rem">
                    <div>
                      <strong>${escapeHtml(f.name)}</strong>
                      <div class="hm-hint">Aba detectada: ${escapeHtml(f.sheet)} · Cabeçalho linha ${f.headerRow} · TOTAL linha ${f.totalRow} (detecção semântica) · ${escapeHtml(f.detectedPeriod)}</div>
                    </div>
                  </label>
                `;
                })
                .join('')}
            </div>
          </div>

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-future-feature="Upload real de arquivos XLSX/CSV" data-future-stage="MIG-01" data-future-desc="A leitura local/privada de arquivos reais com validação de tamanho, tipo e sanitização será implementada em MIG-01.">Selecionar arquivo do computador (MIG-01)</button>
            <button type="button" class="hm-btn hm-btn-primary" data-imp-step="2">Avançar para mapeamento</button>
          </div>
        </section>
      `;
    } else if (state.importStep === 2) {
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" style="margin-bottom:0.75rem">2. Mapeamento semântico e período sugerido</h2>

          ${
            state.importMode === 'patrimonio'
              ? `
            <div class="hm-callout hm-callout-action" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Layout patrimonial opcional detectado (RF-10.5 · D-17 / D-23)</div>
              <p>A aba “Histórico Mensal” será conciliada com “Matriz por Categorias” sem somar o agregado “Dinheiro + Estoque” duas vezes. Linhas de template vazias serão excluídas e projeções separadas de saldos reais.</p>
            </div>
          `
              : state.importMode === 'estoque'
                ? `
            <div class="hm-callout hm-callout-action" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Fluxo separado de estoque inicial (RF-10.4 / CA-31)</div>
              <p>Cria unidades físicas reais com identidade individual. Datas de entrada e custos desconhecidos permanecem sinalizados como ausentes (nunca zero fictício).</p>
            </div>
          `
                : `
            <div class="hm-callout hm-callout-attention" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Cenário histórico: mês conhecido, data exata e recebimento ausentes (CA-29)</div>
              <p>O nome do arquivo sugere competência mensal (Nov/2026 e Dez/2026). Nenhuma data exata será inventada e nenhum lançamento de caixa será criado automaticamente.</p>
            </div>

            <div class="hm-table-wrap" style="margin-bottom:0.9rem">
              <table class="hm-table">
                <thead>
                  <tr>
                    <th>Coluna na planilha</th>
                    <th>Destino no Hardware Manager</th>
                    <th>Regra de validação</th>
                  </tr>
                </thead>
                <tbody>
                  <tr><td>B — Produto Vendido</td><td>Descrição histórica original</td><td>Preserva original (inclusive se armazenado como número)</td></tr>
                  <tr><td>C — Custo Unitário</td><td>Custo unitário informado</td><td>Zero explícito exige confirmação; vazio = desconhecido</td></tr>
                  <tr><td>D — Quantidade Vendida</td><td>Quantidade</td><td>Vazio ≠ 0 e ≠ 1; exige revisão manual</td></tr>
                  <tr><td>E / G — Totais por Item</td><td>Conferência independente</td><td>Recalcula C×D e D×F; divergência abre alerta</td></tr>
                  <tr><td>Nome do arquivo</td><td>Competência mensal</td><td>Granularidade mês; não entra em giro nem caixa</td></tr>
                  <tr><td>TOTAL / RELATÓRIO FINAL</td><td>Reconciliação apenas</td><td>Excluídos da lista transacional (linhas 18 e 38)</td></tr>
                </tbody>
              </table>
            </div>

            <div class="hm-panel-subtle" style="margin-bottom:0.9rem">
              <strong class="hm-record-title">Custos variáveis detectados na planilha (conferência D-18)</strong>
              ${DATA.importSample.variableExpensesDetected
                .map(
                  (ex) => `
                <p class="hm-hint" style="margin-top:0.35rem;color:var(--hm-text-secondary)">
                  ${escapeHtml(ex.name)}: ${escapeHtml(ex.percentInformed)} sobre ${formatBRL(ex.baseCents)} = <strong class="hm-num">${formatBRL(ex.valueCents)}</strong> — ${escapeHtml(ex.note)}
                </p>
              `
                )
                .join('')}
            </div>
          `
          }

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-imp-step="1">Voltar à origem</button>
            <button type="button" class="hm-btn hm-btn-primary" data-imp-step="3">Abrir prévia editável</button>
          </div>
        </section>
      `;
    } else if (state.importStep === 3) {
      if (state.importMode === 'patrimonio') {
        stepHtml = `
          <section class="hm-panel">
            <div class="hm-callout hm-callout-action" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Área de preparação: fotografias patrimoniais opcionais (D-17 / D-23)</div>
              <p>Escolha quais fotografias reais importar. Projeções aparecem marcadas separadamente e bens pessoais nunca entram como estoque de revenda.</p>
            </div>

            <div class="hm-mobile-cards" style="display:flex;margin-bottom:0.9rem">
              ${state.patrimonySnapshots
                .map(
                  (p) => `
                <article class="hm-record-card">
                  <div class="hm-record-head">
                    <label class="hm-check-label" style="min-height:36px">
                      <input type="checkbox" data-pat-toggle="${p.id}" ${p.include ? 'checked' : ''}>
                      <strong>${escapeHtml(p.period)}</strong>
                    </label>
                    ${badgeHtml(p.nature, p.nature.startsWith('Real') ? 'gain' : 'attention', p.nature.startsWith('Real') ? '✓' : '!')}
                  </div>
                  <dl class="hm-dl-grid">
                    <div><dt>Dinheiro + Estoque conciliado</dt><dd class="hm-num">${formatBRL(p.cashAndStockTotalCents)}</dd></div>
                    <div><dt>Caixa / Estoque detalhados</dt><dd class="hm-num">${formatBRL(p.cashCents)} / ${formatBRL(p.stockCostCents)}</dd></div>
                    <div><dt>Bens pessoais (fora da empresa)</dt><dd class="hm-num">${formatBRL(p.personalAssetsCents)}</dd></div>
                  </dl>
                  <p class="hm-hint">${escapeHtml(p.personalDetail)}</p>
                </article>
              `
                )
                .join('')}
            </div>

            <div class="hm-actions-row" style="justify-content:space-between">
              <button type="button" class="hm-btn hm-btn-subtle" data-imp-step="2">Voltar ao mapeamento</button>
              <button type="button" class="hm-btn hm-btn-primary" data-imp-step="4">Revisar confirmação seletiva (${selectedPatrimony.length})</button>
            </div>
          </section>
        `;
      } else {
        const filteredRows = state.importRows.filter((r) => {
          if (state.importFilter === 'todas') return true;
          if (state.importFilter === 'prontas') return r.issueType === 'ok';
          if (state.importFilter === 'alertas') return ['zero_cost', 'missing_fields', 'divergence'].includes(r.issueType);
          if (state.importFilter === 'conflitos') return ['duplicate_exact', 'conflict_similar'].includes(r.issueType);
          return true;
        });

        stepHtml = `
          <section class="hm-panel">
            <div class="hm-callout hm-callout-action" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Área temporária de preparação — produção intacta até o aceite</div>
              <p>Revise, corrija campos inline e selecione apenas as linhas que deseja efetivar. Zero explícito (R$ 0,00) aparece distinto de ausência (vazio).</p>
            </div>

            <div class="hm-actions-row" style="margin-bottom:0.85rem" role="group" aria-label="Filtrar linhas da prévia">
              ${[
                ['todas', `Todas (${state.importRows.length})`],
                ['prontas', 'Prontas'],
                ['alertas', 'Zero, ausência e divergência'],
                ['conflitos', 'Duplicidades e conflitos'],
              ]
                .map(
                  ([k, label]) => `
                <button type="button" class="hm-tab" data-imp-filter="${k}" aria-pressed="${state.importFilter === k}">${escapeHtml(label)}</button>
              `
                )
                .join('')}
            </div>

            <div class="hm-mobile-cards" style="display:flex;margin-bottom:0.9rem">
              ${filteredRows
                .map((r) => {
                  const tone =
                    r.issueType === 'ok'
                      ? 'gain'
                      : r.issueType === 'duplicate_exact' || r.issueType === 'conflict_similar'
                        ? 'loss'
                        : 'attention';
                  const costLabel =
                    r.unitCostCents === null
                      ? 'Ausente (vazio ≠ zero)'
                      : r.unitCostCents === 0
                        ? 'R$ 0,00 (zero explícito)'
                        : formatBRL(r.unitCostCents);
                  const qtyLabel = r.quantity === null ? 'Ausente (vazio ≠ 0/1)' : `${r.quantity} un.`;

                  return `
                  <article class="hm-record-card">
                    <div class="hm-record-head">
                      <label class="hm-check-label" style="min-height:36px">
                        <input
                          type="checkbox"
                          data-imp-select-row="${r.id}"
                          ${r.selected ? 'checked' : ''}
                          ${r.issueType === 'duplicate_exact' ? 'disabled' : ''}
                        >
                        <strong class="hm-record-title">${escapeHtml(r.normalizedProduct)}</strong>
                      </label>
                      ${badgeHtml(r.issueLabel, tone, statusSymbol(tone))}
                    </div>

                    <p class="hm-record-sub">${escapeHtml(r.sourceRef)} · Competência: ${escapeHtml(r.competence)}</p>

                    <dl class="hm-dl-grid">
                      <div><dt>Custo unitário</dt><dd class="hm-num">${escapeHtml(costLabel)}</dd></div>
                      <div><dt>Quantidade</dt><dd class="hm-num">${escapeHtml(qtyLabel)}</dd></div>
                      <div><dt>Preço unitário</dt><dd class="hm-num">${formatBRL(r.unitPriceCents)}</dd></div>
                      <div><dt>Data exata / Caixa</dt><dd>Ausentes (não cria caixa)</dd></div>
                    </dl>

                    <p class="hm-hint" style="color:var(--hm-text-secondary)">${escapeHtml(r.issueDetail)}</p>

                    <div class="hm-actions-row">
                      <span class="hm-pill">Classificação: ${escapeHtml(r.classification)}</span>
                      ${
                        r.issueType !== 'duplicate_exact'
                          ? `<button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-imp-edit-row="${r.id}">Corrigir / classificar</button>`
                          : ''
                      }
                      ${
                        r.issueType === 'conflict_similar'
                          ? `
                        <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-imp-conflict="${r.id}" data-conflict-choice="distinta">Importar como distinta</button>
                        <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-imp-conflict="${r.id}" data-conflict-choice="ignorar">Ignorar conflito</button>
                      `
                          : ''
                      }
                    </div>
                  </article>
                `;
                })
                .join('')}
            </div>

            <div class="hm-actions-row" style="justify-content:space-between">
              <button type="button" class="hm-btn hm-btn-subtle" data-imp-step="2">Voltar ao mapeamento</button>
              <button type="button" class="hm-btn hm-btn-primary" data-imp-step="4">Avançar para confirmação seletiva (${selectedRows.length})</button>
            </div>
          </section>
        `;
      }
    } else if (state.importStep === 4) {
      const countToImport = state.importMode === 'patrimonio' ? selectedPatrimony.length : selectedRows.length;
      const pendingCount =
        state.importMode === 'patrimonio'
          ? state.patrimonySnapshots.length - selectedPatrimony.length
          : state.importRows.length - selectedRows.length;

      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" style="margin-bottom:0.75rem">4. Confirmação seletiva antes de gravar</h2>

          <div class="hm-kpi-grid" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Registros selecionados</p>
              <p class="hm-kpi-value hm-kpi-value-gain">${countToImport}</p>
              <p class="hm-hint">Somente linhas marcadas por você serão efetivadas.</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Ignorados / pendentes / duplicados</p>
              <p class="hm-kpi-value">${pendingCount}</p>
              <p class="hm-hint">Permanecem fora da efetivação sem perda de rastreio.</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Impacto no Caixa atual</p>
              <p class="hm-kpi-value hm-num">R$ 0,00</p>
              <p class="hm-hint">Importação legada nunca cria caixa fictício (CA-29).</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Data de corte operacional (D-11)</p>
              <p class="hm-kpi-value hm-num">${escapeHtml(DATA.meta.dataCorteMigracao)}</p>
              <p class="hm-hint">Evita sobreposição com vendas do aplicativo.</p>
            </div>
          </div>

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-imp-step="3">Voltar à prévia</button>
            <div class="hm-actions-row">
              <button type="button" class="hm-btn hm-btn-ghost" data-imp-confirm-fail>Simular falha parcial</button>
              <button type="button" class="hm-btn hm-btn-primary" data-imp-confirm ${countToImport === 0 ? 'disabled' : ''}>Confirmar importação seletiva</button>
            </div>
          </div>
        </section>
      `;
    } else {
      const rep = state.importConfirmedReport || {
        batchId: 'LOTE-IMP-005',
        imported: selectedRows.length || 1,
        pending: Math.max(0, state.importRows.length - (selectedRows.length || 1)),
        failed: state.importSimulatedFailure ? 1 : 0,
        undone: false,
      };

      stepHtml = `
        <section class="hm-panel">
          <div class="hm-section-head">
            <h2 class="hm-section-title">5. Resultado da importação e histórico de lotes</h2>
            ${badgeHtml(rep.undone ? 'Revertido por compensação' : rep.failed > 0 ? 'Concluído com falha retentável' : 'Lote concluído', rep.undone ? 'neutral' : rep.failed > 0 ? 'attention' : 'gain', rep.failed > 0 ? '!' : '✓')}
          </div>

          ${
            rep.failed > 0
              ? `
            <div class="hm-callout hm-callout-loss" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Falha parcial simulada — recuperação idempotente disponível (CA-33)</div>
              <p>${rep.imported} linha(s) confirmada(s) e 1 linha falhou por interrupção simulada. Você pode repetir o lote sem duplicar as linhas já efetivadas.</p>
              <div class="hm-actions-row" style="margin-top:0.35rem">
                <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" data-imp-retry>Repetir somente pendentes (idempotente)</button>
              </div>
            </div>
          `
              : `
            <div class="hm-callout hm-callout-gain" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Lote ${escapeHtml(rep.batchId)} registrado com proveniência completa</div>
              <p>${rep.imported} registro(s) efetivado(s) em histórico legado separado · ${rep.pending} linha(s) mantida(s) fora · Caixa atual inalterado (R$ 0,00).</p>
            </div>
          `
          }

          <div class="hm-actions-row" style="margin-bottom:1rem">
            <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-nav="dashboard">Ver no Dashboard (Histórico legado)</button>
            <button type="button" class="hm-btn hm-btn-danger hm-btn-sm" data-imp-undo ${rep.undone ? 'disabled' : ''}>Desfazer lote com segurança (compensação)</button>
            <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-imp-step="1">Nova importação</button>
          </div>

          <h3 class="hm-section-title" style="font-size:0.95rem;margin-bottom:0.5rem">Histórico de lotes importados</h3>
          <div class="hm-table-wrap">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Lote</th>
                  <th>Data</th>
                  <th>Arquivo</th>
                  <th class="hm-num">Importadas</th>
                  <th class="hm-num">Pendentes</th>
                  <th>Situação</th>
                </tr>
              </thead>
              <tbody>
                ${state.importBatches
                  .map(
                    (b) => `
                  <tr>
                    <td><strong translate="no">${escapeHtml(b.id)}</strong></td>
                    <td class="hm-num">${escapeHtml(b.date)}</td>
                    <td>${escapeHtml(b.file)}</td>
                    <td class="hm-num">${b.imported}</td>
                    <td class="hm-num">${b.pending}</td>
                    <td>${escapeHtml(b.status)}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </section>
      `;
    }

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Importação assistida XLSX / CSV</h1>
            <p class="hm-page-desc">Transferência seletiva de planilhas sem sobrescrever histórico nem criar caixa fictício (RF-10 · D-11 / D-18 / D-17).</p>
          </div>
        </div>

        <ol class="hm-stepper" aria-label="Etapas da importação">
          ${steps
            .map((s) => {
              const cls = s.n === state.importStep ? 'hm-step-active' : s.n < state.importStep ? 'hm-step-done' : '';
              return `
                <li>
                  <button type="button" class="hm-step hm-step-btn ${cls}" data-imp-step="${s.n}" ${s.n === state.importStep ? 'aria-current="step"' : ''}>
                    <span class="hm-step-num">${s.n}</span>
                    <span>${escapeHtml(s.label)}</span>
                  </button>
                </li>
              `;
            })
            .join('')}
        </ol>

        ${stepHtml}
      </div>
    `;
  }

  // Modal para editar uma linha na prévia da importação
  function openEditImportRowModal(rowId) {
    const row = state.importRows.find((r) => r.id === rowId);
    if (!row) return;
    openModal({
      title: `Corrigir linha ${row.id}`,
      subtitle: row.sourceRef,
      bodyHtml: `
        <form id="imp-edit-form" data-imp-edit-id="${escapeHtml(row.id)}" class="hm-form-grid">
          <div class="hm-field" style="grid-column:1 / -1">
            <label class="hm-label" for="imp-edit-prod">Descrição normalizada (original: “${escapeHtml(row.originalProduct)}”)</label>
            <input id="imp-edit-prod" name="product" type="text" class="hm-input" value="${escapeHtml(row.normalizedProduct)}">
          </div>
          <div class="hm-field">
            <label class="hm-label" for="imp-edit-cost">Custo unitário (deixe vazio se ausente; 0,00 se zero explícito)</label>
            <input id="imp-edit-cost" name="cost" type="text" inputmode="decimal" class="hm-input hm-num" value="${row.unitCostCents === null ? '' : escapeHtml(centsToInput(row.unitCostCents))}" placeholder="Vazio = ausente…">
          </div>
          <div class="hm-field">
            <label class="hm-label" for="imp-edit-qty">Quantidade (deixe vazio se desconhecida)</label>
            <input id="imp-edit-qty" name="qty" type="number" min="1" step="1" class="hm-input hm-num" value="${row.quantity === null ? '' : row.quantity}" placeholder="Vazio = ausente…">
          </div>
          <div class="hm-field" style="grid-column:1 / -1">
            <label class="hm-label" for="imp-edit-class">Classificação da linha</label>
            <select id="imp-edit-class" name="classification" class="hm-select">
              ${['Venda histórica', 'Estoque inicial', 'Operação em andamento', 'Pendência (confirmar custo R$ 0,00)', 'Ignorado']
                .map((opt) => `<option value="${opt}" ${row.classification === opt ? 'selected' : ''}>${opt}</option>`)
                .join('')}
            </select>
          </div>
        </form>
      `,
      footerHtml: `
        <button type="button" class="hm-btn hm-btn-subtle" data-close-modal>Cancelar</button>
        <button type="submit" form="imp-edit-form" class="hm-btn hm-btn-primary">Salvar correção na prévia</button>
      `,
    });
  }

  // Modal de cancelamento de reserva exigindo decisão explícita sobre o sinal (D-06 / CA-07)
  function openCancelReservationModal(resId) {
    const res = state.reservations.find((r) => r.id === resId);
    if (!res) return;
    openModal({
      title: `Tratar cancelamento da reserva ${res.id}`,
      subtitle: `${res.itemTitle} · Sinal recebido: ${formatBRL(res.depositCents)}`,
      bodyHtml: `
        <div class="hm-callout hm-callout-attention">
          <div class="hm-callout-title">Tratamento obrigatório do sinal (RF-04 / D-06)</div>
          <p>O sistema não presume retenção automática nem devolução silenciosa. Escolha o destino explícito do sinal antes de liberar o item ao estoque disponível.</p>
        </div>
        <form id="cancel-res-form" data-cancel-res-id="${escapeHtml(res.id)}">
          <fieldset class="hm-fieldset">
            <legend>Destino do sinal de ${formatBRL(res.depositCents)}</legend>
            <label class="hm-check-label" style="display:flex">
              <input type="radio" name="depositAction" value="devolver" checked>
              <span>Devolver integralmente ao comprador (registra saída de caixa de ${formatBRL(res.depositCents)} · CA-07)</span>
            </label>
            <label class="hm-check-label" style="display:flex">
              <input type="radio" name="depositAction" value="reter">
              <span>Registrar retenção fundamentada (exige motivo e confirmação expressa)</span>
            </label>
          </fieldset>
          <div class="hm-field" style="margin-top:0.75rem">
            <label class="hm-label" for="cancel-res-reason">Motivo / fundamento do cancelamento</label>
            <input id="cancel-res-reason" name="reason" type="text" class="hm-input" value="Desistência do comprador dentro do combinado" required>
          </div>
        </form>
      `,
      footerHtml: `
        <button type="button" class="hm-btn hm-btn-subtle" data-close-modal>Voltar</button>
        <button type="submit" form="cancel-res-form" class="hm-btn hm-btn-danger">Confirmar cancelamento e liberar item</button>
      `,
    });
  }

  // Render principal
  function renderApp() {
    renderNavigation();
    const main = document.getElementById('conteudo-principal');
    let html = '';
    switch (state.route) {
      case 'dashboard':
        html = renderDashboard();
        break;
      case 'aquisicoes':
        html = renderAcquisitionsList();
        break;
      case 'aquisicao-nova':
        html = renderAcquisitionWizard();
        break;
      case 'aquisicao-detalhe':
        html = renderAcquisitionDetail();
        break;
      case 'estoque':
        html = renderInventory();
        break;
      case 'item-detalhe':
        html = renderItemDetail();
        break;
      case 'vendas':
        html = renderSalesAndReservations();
        break;
      case 'venda-nova':
        html = renderSaleWizard();
        break;
      case 'trocas':
        html = renderTrades();
        break;
      case 'troca-nova':
        html = renderTradeWizard();
        break;
      case 'importar':
        html = renderImportWizard();
        break;
      default:
        html = renderDashboard();
    }
    main.innerHTML = html;
  }

  // =========================================================================
  // DELEGAÇÃO DE EVENTOS
  // =========================================================================
  document.addEventListener('click', (event) => {
    const target = event.target.closest('button, a');
    if (!target) {
      if (event.target.id === 'modal-backdrop') closeModal();
      return;
    }

    if (target.id === 'modal-close-btn' || target.hasAttribute('data-close-modal')) {
      closeModal();
      return;
    }

    if (target.hasAttribute('data-open-new-op')) {
      openNewOperationModal();
      return;
    }

    if (target.hasAttribute('data-open-more') || target.hasAttribute('data-open-prefs')) {
      openMobileMoreModal();
      return;
    }

    if (target.hasAttribute('data-open-decisions')) {
      openDecisionsModal();
      return;
    }

    if (target.hasAttribute('data-open-decisions-from-modal')) {
      closeModal();
      openDecisionsModal();
      return;
    }

    if (target.hasAttribute('data-future-feature')) {
      openFutureStageNotice(
        target.getAttribute('data-future-feature'),
        target.getAttribute('data-future-stage'),
        target.getAttribute('data-future-desc')
      );
      return;
    }

    if (target.hasAttribute('data-reset-ui-state')) {
      state.uiState = 'normal';
      renderApp();
      showToast('Exibição restaurada para o estado normal com exemplos.');
      return;
    }

    if (target.hasAttribute('data-retry-recovery')) {
      state.uiState = 'normal';
      renderApp();
      showToast('Conexão restabelecida e tela carregada sem perda de dados.');
      return;
    }

    if (target.hasAttribute('data-nav-recover')) {
      state.uiState = 'normal';
      navigate(target.getAttribute('data-nav-recover'));
      return;
    }

    if (target.hasAttribute('data-nav')) {
      navigate(target.getAttribute('data-nav'));
      return;
    }

    if (target.hasAttribute('data-nav-close')) {
      closeModal();
      navigate(target.getAttribute('data-nav-close'));
      return;
    }

    if (target.hasAttribute('data-nav-sale-mode')) {
      closeModal();
      state.saleWizard.mode = target.getAttribute('data-nav-sale-mode');
      state.saleWizard.fromReservationId = null;
      state.saleWizard.reusedDepositCents = 0;
      state.saleWizard.step = 1;
      navigate('venda-nova');
      return;
    }

    // Dashboard
    if (target.hasAttribute('data-dash-tab')) {
      state.dashTab = target.getAttribute('data-dash-tab');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-dash-tab-jump')) {
      state.dashTab = target.getAttribute('data-dash-tab-jump');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-filter-inventory-cat')) {
      state.invCategory = target.getAttribute('data-filter-inventory-cat');
      state.invStatus = 'Todos';
      state.invSearch = '';
      navigate('estoque');
      showToast(`Estoque filtrado pela categoria ${state.invCategory}.`);
      return;
    }

    if (target.hasAttribute('data-open-import-patrimonio')) {
      state.importMode = 'patrimonio';
      state.importStep = 3;
      navigate('importar');
      return;
    }

    // Aquisições
    if (target.hasAttribute('data-acq-filter')) {
      state.acqFilterCost = target.getAttribute('data-acq-filter');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-open-acq')) {
      navigate('aquisicao-detalhe', target.getAttribute('data-open-acq'));
      return;
    }

    if (target.hasAttribute('data-acq-step')) {
      state.acqWizard.step = Number(target.getAttribute('data-acq-step'));
      renderApp();
      return;
    }

    if (target.hasAttribute('data-acq-alloc-mode')) {
      const mode = target.getAttribute('data-acq-alloc-mode');
      state.acqWizard.allocationMode = mode;
      if (mode === 'pendente') {
        state.acqWizard.costMode = 'pendente';
      } else if (state.acqWizard.costMode === 'pendente') {
        state.acqWizard.costMode = 'conhecido';
      }
      renderApp();
      return;
    }

    if (target.hasAttribute('data-acq-demo-100')) {
      state.acqWizard.costMode = 'conhecido';
      state.acqWizard.contractedReais = '1,00';
      state.acqWizard.entryExpenseReais = '0,00';
      state.acqWizard.allocationMode = 'proporcional';
      state.acqWizard.components = [
        { name: 'Cabo DisplayPort (Peça 1)', category: 'SSD / RAM', condition: 'Usado', status: 'Disponível', weight: 1, manualCents: 34, defect: '' },
        { name: 'Cabo HDMI (Peça 2)', category: 'SSD / RAM', condition: 'Usado', status: 'Disponível', weight: 1, manualCents: 33, defect: '' },
        { name: 'Adaptador PCIe (Peça 3)', category: 'SSD / RAM', condition: 'Usado', status: 'Disponível', weight: 1, manualCents: 33, defect: '' },
      ];
      renderApp();
      showToast('Exemplo CA-02 aplicado: 100 centavos divididos em 34 / 33 / 33 centavos.');
      return;
    }

    if (target.hasAttribute('data-acq-add-comp')) {
      state.acqWizard.components.push({
        name: `Componente exemplo ${state.acqWizard.components.length + 1}`,
        category: 'SSD / RAM',
        condition: 'Usado',
        status: 'Disponível',
        weight: 300,
        manualCents: 0,
        defect: '',
      });
      renderApp();
      return;
    }

    if (target.hasAttribute('data-acq-remove-comp')) {
      const idx = Number(target.getAttribute('data-acq-remove-comp'));
      state.acqWizard.components.splice(idx, 1);
      renderApp();
      return;
    }

    if (target.hasAttribute('data-acq-confirm')) {
      const w = state.acqWizard;
      const newId = `AQ-2026-0${state.acquisitions.length + 1}`;
      const unknown = w.costMode === 'desconhecido';
      const pending = w.costMode === 'pendente' || w.allocationMode === 'pendente';
      const contractedCents = unknown ? null : parseReaisToCents(w.contractedReais);
      const expenseCents = unknown ? 0 : parseReaisToCents(w.entryExpenseReais) || 0;
      const totalDist = contractedCents === null ? null : contractedCents + expenseCents;
      const paidCents = unknown
        ? null
        : w.paymentMode === 'vista'
          ? totalDist
          : w.paymentMode === 'prazo'
            ? 0
            : parseReaisToCents(w.paidNowReais) || 0;

      const allocValues =
        unknown || pending
          ? w.components.map(() => null)
          : w.allocationMode === 'proporcional'
            ? allocateLargestRemainder(
                totalDist,
                w.components.map((c) => c.weight)
              )
            : w.components.map((c) => c.manualCents);

      state.acquisitions.unshift({
        id: newId,
        title: w.title || `Nova aquisição ${newId}`,
        type: w.type,
        date: w.date,
        dateBr: w.date.split('-').reverse().join('/'),
        seller: w.seller || 'Não informado',
        costStatus: unknown ? 'desconhecido' : pending ? 'pendente_alocacao' : 'alocado',
        contractedCostCents: contractedCents,
        entryExpenseCents: expenseCents,
        paidCents,
        paymentStatus: w.paymentMode === 'vista' ? 'Pago à vista' : w.paymentMode === 'prazo' ? 'A prazo' : 'Pagamento parcial',
        allocationMode: unknown ? 'Custo desconhecido' : pending ? 'Alocação pendente' : w.allocationMode,
        status: unknown ? 'Custo desconhecido · Aberto' : pending ? 'Alocação pendente · Aberto' : 'Aberto · Alocado',
        statusTone: unknown || pending ? 'attention' : 'action',
        ageDays: 0,
        recoveredCashCents: 0,
        realizedProfitCents: null,
        receivablesCents: 0,
        remainingStockCostCents: unknown || pending ? null : totalDist,
        projectedExtraCents: 0,
        recoveryDays: null,
        closingDays: null,
        notes: 'Registrado localmente na sessão de demonstração de UX-01.',
        timeline: [{ date: w.date.split('-').reverse().join('/'), kind: 'Aquisição', text: `Entrada simulada com ${w.components.length} unidade(s).` }],
      });

      w.components.forEach((c, idx) => {
        const itId = `IT-0${state.inventory.length + 10}`;
        state.inventory.unshift({
          id: itId,
          sku: `HM-EX-${String(state.inventory.length + 30).padStart(4, '0')}`,
          title: c.name,
          category: c.category,
          brand: 'Exemplo',
          model: c.name,
          condition: c.condition,
          status: c.status,
          statusTone: c.status === 'Disponível' ? 'gain' : 'attention',
          ageDays: 0,
          ageTier: 'Saudável (0–15 d)',
          acquisitionId: newId,
          originSummary: `${newId} (Cadastro simulado)`,
          costCents: allocValues[idx],
          costNote: unknown ? 'Custo desconhecido' : pending ? 'Alocação pendente no lote' : 'Alocado na entrada',
          announcedPriceCents: null,
          minPriceCents: null,
          estimatedLiquidationCents: null,
          soldPriceCents: null,
          physicalInStock: true,
          availableForSale: c.status === 'Disponível',
          openedPhysically: 'Ainda não avaliado',
          maintenanceCostCents: 0,
          defects: c.defect || 'Nenhuma avaria informada.',
          priceHistory: [],
          movements: [{ date: w.date.split('-').reverse().join('/'), type: 'Entrada', detail: `Aquisição simulada ${newId}.` }],
        });
      });

      state.acqWizard.step = 1;
      navigate('aquisicao-detalhe', newId);
      showToast(`Aquisição ${newId} simulada com sucesso nesta sessão.`);
      return;
    }

    // Estoque
    if (target.hasAttribute('data-open-item')) {
      navigate('item-detalhe', target.getAttribute('data-open-item'));
      return;
    }

    if (target.hasAttribute('data-inv-clear')) {
      state.invSearch = '';
      state.invStatus = 'Todos';
      state.invCondition = 'Todas';
      state.invAge = 'Todas';
      state.invOrigin = 'Todas';
      state.invCategory = 'Todas';
      renderApp();
      return;
    }

    if (target.hasAttribute('data-sell-item')) {
      const it = state.inventory.find((i) => i.id === target.getAttribute('data-sell-item'));
      state.saleWizard.mode = 'venda';
      state.saleWizard.itemId = it.id;
      state.saleWizard.grossReais = centsToInput(it.announcedPriceCents || 50000);
      state.saleWizard.fromReservationId = null;
      state.saleWizard.reusedDepositCents = 0;
      state.saleWizard.step = 1;
      navigate('venda-nova');
      return;
    }

    // Vendas & Reservas
    if (target.hasAttribute('data-sales-tab')) {
      state.salesTab = target.getAttribute('data-sales-tab');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-sale-mode')) {
      state.saleWizard.mode = target.getAttribute('data-sale-mode');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-sale-step')) {
      state.saleWizard.step = Number(target.getAttribute('data-sale-step'));
      renderApp();
      return;
    }

    if (target.hasAttribute('data-convert-res')) {
      const res = state.reservations.find((r) => r.id === target.getAttribute('data-convert-res'));
      if (res) {
        state.saleWizard.mode = 'venda';
        state.saleWizard.fromReservationId = res.id;
        state.saleWizard.itemId = res.itemId;
        state.saleWizard.customer = res.customer;
        state.saleWizard.grossReais = centsToInput(res.agreedTotalCents);
        state.saleWizard.discountReais = '0,00';
        state.saleWizard.feesReais = '0,00';
        state.saleWizard.reusedDepositCents = res.depositCents;
        state.saleWizard.paidNowReais = centsToInput(res.balanceCents);
        state.saleWizard.step = 2;
        navigate('venda-nova');
        showToast(`Reserva ${res.id} carregada com sinal reaproveitado (${formatBRL(res.depositCents)}).`);
      }
      return;
    }

    if (target.hasAttribute('data-cancel-res')) {
      openCancelReservationModal(target.getAttribute('data-cancel-res'));
      return;
    }

    if (target.hasAttribute('data-sale-confirm')) {
      const w = state.saleWizard;
      const item = state.inventory.find((i) => i.id === w.itemId);
      const grossCents = parseReaisToCents(w.grossReais) || 0;
      const discountCents = parseReaisToCents(w.discountReais) || 0;
      const feesCents = parseReaisToCents(w.feesReais) || 0;
      const buyerNet = Math.max(0, grossCents - discountCents);
      const netRev = Math.max(0, buyerNet - feesCents);
      const paidNow = parseReaisToCents(w.paidNowReais) || 0;

      if (w.mode === 'reserva') {
        const resId = `RES-0${state.reservations.length + 15}`;
        state.reservations.unshift({
          id: resId,
          itemId: item.id,
          itemTitle: `${item.model} (${item.sku})`,
          customer: w.customer || 'Comprador não informado',
          createdDate: w.cashDate.split('-').reverse().join('/'),
          expiresDate: w.expiresDate.split('-').reverse().join('/'),
          agreedTotalCents: grossCents,
          depositCents: paidNow,
          depositDate: w.cashDate.split('-').reverse().join('/'),
          balanceCents: Math.max(0, grossCents - paidNow),
          paymentMethod: w.paymentMethod,
          status: 'Ativa com sinal',
          statusTone: 'action',
          notes: 'Reserva simulada na sessão UX-01. Sinal registrado no caixa sem reconhecer receita.',
        });
        if (item) {
          item.status = 'Reservado';
          item.statusTone = 'action';
          item.availableForSale = false;
        }
        state.salesTab = 'reservas';
        state.saleWizard.step = 1;
        navigate('vendas');
        showToast(`Reserva ${resId} criada. Item bloqueado e sinal registrado no caixa.`);
      } else {
        const saleId = `VN-2026-${state.sales.length + 12}`;
        const reused = w.reusedDepositCents || 0;
        const receivable = Math.max(0, buyerNet - paidNow - reused);
        state.sales.unshift({
          id: saleId,
          title: `Venda ${item ? item.model : 'Item'} (${saleId})`,
          items: [item ? item.title : 'Item'],
          customer: w.customer || 'Comprador não informado',
          channel: w.channel,
          competenceDate: w.competenceDate.split('-').reverse().join('/'),
          grossCents,
          discountCents,
          feesCents,
          netRevenueCents: netRev,
          paidNowCents: paidNow,
          paidDate: w.cashDate.split('-').reverse().join('/'),
          reusedDepositCents: reused,
          receivableCents: receivable,
          receivableDue: receivable > 0 ? w.receivableDue.split('-').reverse().join('/') : 'Quitada',
          costCents: item ? item.costCents : null,
          profitCents: item && item.costCents !== null ? netRev - item.costCents : null,
          status: receivable > 0 ? 'Concluída · Com recebível' : 'Concluída e quitada',
          statusTone: receivable > 0 ? 'action' : 'gain',
          note: 'Venda simulada na sessão UX-01 (competência e caixa separados).',
        });
        if (item) {
          item.status = 'Vendido';
          item.statusTone = 'gain';
          item.physicalInStock = false;
          item.availableForSale = false;
          item.soldPriceCents = grossCents;
        }
        if (w.fromReservationId) {
          state.reservations = state.reservations.filter((r) => r.id !== w.fromReservationId);
        }
        state.salesTab = 'vendas';
        state.saleWizard.step = 1;
        state.saleWizard.fromReservationId = null;
        state.saleWizard.reusedDepositCents = 0;
        navigate('vendas');
        showToast(`Venda ${saleId} simulada com competência, caixa e recebível separados.`);
      }
      return;
    }

    // Trocas
    if (target.hasAttribute('data-select-trade')) {
      state.selectedTradeId = target.getAttribute('data-select-trade');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-trade-step')) {
      state.tradeWizard.step = Number(target.getAttribute('data-trade-step'));
      renderApp();
      return;
    }

    if (target.hasAttribute('data-trade-preset')) {
      const p = target.getAttribute('data-trade-preset');
      if (p === '1:1') {
        state.tradeWizard.preset = '1:1';
        state.tradeWizard.delivered = [
          { sku: 'HM-GPU-0009', name: 'GPU RTX 3060 12GB', origin: 'AQ-2026-04', costCents: 100000 },
        ];
        state.tradeWizard.received = [
          { name: 'GPU RX 6700 XT 12GB', condition: 'Seminovo', agreedReais: '1000,00' },
        ];
        state.tradeWizard.bootDirection = 'recebida';
        state.tradeWizard.bootReais = '300,00';
      } else {
        state.tradeWizard.preset = 'multipla';
        state.tradeWizard.delivered = [
          { sku: 'HM-GPU-0006', name: 'GPU RTX 3070 8GB (GPU A)', origin: 'AQ-2026-04', costCents: 130000 },
          { sku: 'HM-PSU-0007', name: 'Fonte 750W Gold (Fonte A)', origin: 'AQ-2026-04', costCents: 20000 },
        ];
        state.tradeWizard.received = [
          { name: 'GPU RTX 4060 Ti 8GB (GPU B)', condition: 'Seminovo', agreedReais: '1600,00' },
          { name: 'Fonte 650W 80+ Bronze (Fonte B)', condition: 'Usado', agreedReais: '200,00' },
        ];
        state.tradeWizard.bootDirection = 'recebida';
        state.tradeWizard.bootReais = '550,00';
      }
      renderApp();
      showToast(`Cenário de troca ${p === '1:1' ? '1:1' : 'GPU + fonte por GPU + fonte + R$ 550'} carregado.`);
      return;
    }

    if (target.hasAttribute('data-trade-add-recv')) {
      state.tradeWizard.received.push({
        name: `Peça recebida ${state.tradeWizard.received.length + 1}`,
        condition: 'Usado',
        agreedReais: '250,00',
      });
      renderApp();
      return;
    }

    if (target.hasAttribute('data-trade-remove-recv')) {
      state.tradeWizard.received.splice(Number(target.getAttribute('data-trade-remove-recv')), 1);
      renderApp();
      return;
    }

    if (target.hasAttribute('data-trade-confirm')) {
      const w = state.tradeWizard;
      const isMulti = w.received.length > 1;
      const bootCents = w.bootDirection === 'nenhuma' ? 0 : parseReaisToCents(w.bootReais) || 0;
      const newId = `TR-2026-0${state.trades.length + 1}`;
      state.trades.unshift({
        id: newId,
        kind: isMulti ? 'multipla' : '1:1',
        title: `${isMulti ? 'Troca múltipla' : 'Troca 1:1'} simulada (${newId})`,
        date: w.date.split('-').reverse().join('/'),
        counterparty: w.counterparty || 'Não informado',
        originBatchId: w.delivered[0]?.origin || 'AQ-2026-04',
        status: isMulti ? 'Concluída · Rateio/lucro pendente (D-07)' : 'Concluída · Aguardando revenda',
        statusTone: isMulti ? 'attention' : 'gain',
        ruleStatus: isMulti ? 'Decisão D-07 pendente' : 'Regra 1:1 confirmada',
        delivered: JSON.parse(JSON.stringify(w.delivered)),
        received: w.received.map((r, i) => ({
          sku: `HM-TR-${state.trades.length + 10 + i}`,
          name: r.name,
          condition: r.condition,
          agreedValueCents: parseReaisToCents(r.agreedReais) || 0,
          currentStatus: 'Disponível em estoque (simulado)',
        })),
        bootDirection: w.bootDirection,
        bootCents,
        bootCashDate: w.date.split('-').reverse().join('/'),
        bootReceived: w.bootStatus === 'recebida_hoje',
        expensesCents: parseReaisToCents(w.expensesReais) || 0,
        cashImpactText: `Somente a volta (${formatBRL(bootCents)}) afeta o caixa na data efetiva.`,
        profitRuleText: isMulti
          ? 'Pendente de decisão D-07: o protótipo não calcula nem assume rateio ou lucro intermediário.'
          : 'Lucro final entra no mês da revenda da peça recebida, contando a volta uma única vez.',
        resaleTrace: [
          { step: '1. Origem', label: `Lote ${w.delivered[0]?.origin || 'AQ-2026-04'}`, detail: 'Vínculo de origem preservado na troca.' },
          { step: '2. Troca', label: `${newId} (${w.date.split('-').reverse().join('/')})`, detail: `${w.delivered.length} entregue(s) → ${w.received.length} recebida(s) + volta ${formatBRL(bootCents)}.` },
        ],
      });
      state.selectedTradeId = newId;
      state.tradeWizard.step = 1;
      navigate('trocas');
      showToast(`Troca ${newId} simulada atomicamente nesta sessão.`);
      return;
    }

    // Importação
    if (target.hasAttribute('data-imp-step')) {
      state.importStep = Number(target.getAttribute('data-imp-step'));
      renderApp();
      return;
    }

    if (target.hasAttribute('data-imp-filter')) {
      state.importFilter = target.getAttribute('data-imp-filter');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-imp-edit-row')) {
      openEditImportRowModal(target.getAttribute('data-imp-edit-row'));
      return;
    }

    if (target.hasAttribute('data-imp-conflict')) {
      const rowId = target.getAttribute('data-imp-conflict');
      const choice = target.getAttribute('data-conflict-choice');
      const row = state.importRows.find((r) => r.id === rowId);
      if (row) {
        if (choice === 'distinta') {
          row.issueType = 'ok';
          row.issueLabel = 'Resolvida · Ocorrência distinta';
          row.classification = 'Venda histórica (distinta)';
          row.selected = true;
          showToast(`Conflito ${rowId} marcado para importar como ocorrência distinta.`);
        } else {
          row.classification = 'Ignorado (conflito)';
          row.selected = false;
          showToast(`Conflito ${rowId} ignorado.`);
        }
        renderApp();
      }
      return;
    }

    if (target.hasAttribute('data-imp-confirm') || target.hasAttribute('data-imp-confirm-fail')) {
      const isFail = target.hasAttribute('data-imp-confirm-fail');
      const count =
        state.importMode === 'patrimonio'
          ? state.patrimonySnapshots.filter((p) => p.include).length
          : state.importRows.filter((r) => r.selected && r.issueType !== 'duplicate_exact').length;
      const batchId = `LOTE-IMP-00${state.importBatches.length + 5}`;
      state.importSimulatedFailure = isFail;
      state.importConfirmedReport = {
        batchId,
        imported: isFail ? Math.max(0, count - 1) : count,
        pending: Math.max(0, state.importRows.length - count),
        failed: isFail ? 1 : 0,
        undone: false,
      };
      state.importBatches.unshift({
        id: batchId,
        date: DATA.meta.dataReferencia,
        file: state.importMode === 'patrimonio' ? 'Exemplo_Patrimonio_Evolutivo.xlsx' : 'Exemplo_Vendas_Nov_2026.xlsx',
        imported: state.importConfirmedReport.imported,
        pending: state.importConfirmedReport.pending + (isFail ? 1 : 0),
        status: isFail ? 'Falha parcial (retentável)' : 'Efetivado seletivamente',
      });
      state.importStep = 5;
      renderApp();
      showToast(isFail ? 'Falha parcial simulada. Retentativa segura disponível.' : `Lote ${batchId} efetivado na simulação.`);
      return;
    }

    if (target.hasAttribute('data-imp-retry')) {
      if (state.importConfirmedReport) {
        state.importConfirmedReport.imported += state.importConfirmedReport.failed;
        state.importConfirmedReport.failed = 0;
        if (state.importBatches[0]) {
          state.importBatches[0].imported = state.importConfirmedReport.imported;
          state.importBatches[0].status = 'Concluído após retentativa idempotente';
        }
      }
      state.importSimulatedFailure = false;
      renderApp();
      showToast('Retentativa concluída sem duplicar registros já confirmados.');
      return;
    }

    if (target.hasAttribute('data-imp-undo')) {
      if (state.importConfirmedReport) {
        state.importConfirmedReport.undone = true;
        if (state.importBatches[0]) {
          state.importBatches[0].status = 'Revertido por evento compensatório';
        }
      }
      renderApp();
      showToast('Lote revertido com segurança sem exclusão em cascata.');
    }
  });

  // Inputs, selects e checkboxes
  document.addEventListener('change', (event) => {
    const el = event.target;

    if (el.hasAttribute('data-theme-select')) {
      applyTheme(el.value);
      showToast(`Tema alterado para ${el.options[el.selectedIndex].text}.`);
      return;
    }

    if (el.hasAttribute('data-ui-state-select')) {
      state.uiState = el.value;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-dash-filter')) {
      const f = el.getAttribute('data-dash-filter');
      if (f === 'period') state.dashPeriod = el.value;
      if (f === 'source') state.dashSource = el.value;
      if (f === 'category') state.dashCategory = el.value;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-ranking-metric')) {
      state.rankingMetric = el.value;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-ranking-min-sample')) {
      state.rankingMinSample = el.checked;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-toggle-personal-assets')) {
      state.showPersonalAssets = el.checked;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-inv-filter')) {
      const f = el.getAttribute('data-inv-filter');
      if (f === 'status') state.invStatus = el.value;
      if (f === 'category') state.invCategory = el.value;
      if (f === 'age') state.invAge = el.value;
      if (f === 'origin') state.invOrigin = el.value;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-acq-field')) {
      const field = el.getAttribute('data-acq-field');
      state.acqWizard[field] = el.value;
      if (field === 'costMode' && el.value === 'pendente') {
        state.acqWizard.allocationMode = 'pendente';
      } else if (field === 'costMode' && el.value === 'conhecido' && state.acqWizard.allocationMode === 'pendente') {
        state.acqWizard.allocationMode = 'proporcional';
      }
      renderApp();
      return;
    }

    if (el.hasAttribute('data-comp-idx')) {
      const idx = Number(el.getAttribute('data-comp-idx'));
      const field = el.getAttribute('data-comp-field');
      const comp = state.acqWizard.components[idx];
      if (!comp) return;
      if (field === 'manualCents') {
        comp.manualCents = parseReaisToCents(el.value) || 0;
      } else if (field === 'weight') {
        comp.weight = Number(el.value) || 1;
      } else {
        comp[field] = el.value;
      }
      renderApp();
      return;
    }

    if (el.hasAttribute('data-sale-field')) {
      const field = el.getAttribute('data-sale-field');
      state.saleWizard[field] = el.value;
      if (field === 'itemId') {
        const it = state.inventory.find((i) => i.id === el.value);
        if (it && it.announcedPriceCents) {
          state.saleWizard.grossReais = centsToInput(it.announcedPriceCents);
        }
      }
      renderApp();
      return;
    }

    if (el.hasAttribute('data-trade-field')) {
      state.tradeWizard[el.getAttribute('data-trade-field')] = el.value;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-trecv-idx')) {
      const idx = Number(el.getAttribute('data-trecv-idx'));
      const field = el.getAttribute('data-trecv-field');
      if (state.tradeWizard.received[idx]) {
        state.tradeWizard.received[idx][field] = el.value;
      }
      return;
    }

    if (el.hasAttribute('data-imp-mode')) {
      state.importMode = el.value;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-imp-file')) {
      const fid = el.getAttribute('data-imp-file');
      if (el.checked) {
        if (!state.importSelectedFiles.includes(fid)) state.importSelectedFiles.push(fid);
      } else {
        state.importSelectedFiles = state.importSelectedFiles.filter((id) => id !== fid);
      }
      return;
    }

    if (el.hasAttribute('data-imp-select-row')) {
      const row = state.importRows.find((r) => r.id === el.getAttribute('data-imp-select-row'));
      if (row) {
        row.selected = el.checked;
        renderApp();
      }
      return;
    }

    if (el.hasAttribute('data-pat-toggle')) {
      const p = state.patrimonySnapshots.find((s) => s.id === el.getAttribute('data-pat-toggle'));
      if (p) {
        p.include = el.checked;
        renderApp();
      }
    }
  });

  // Busca em tempo real no estoque
  document.addEventListener('input', (event) => {
    const el = event.target;
    if (el.getAttribute('data-inv-filter') === 'search') {
      state.invSearch = el.value;
      renderApp();
      const reopened = document.getElementById('inv-search');
      if (reopened) {
        reopened.focus();
        reopened.setSelectionRange(reopened.value.length, reopened.value.length);
      }
    }
  });

  // Formulários (busca rápida, preço anunciado, edição de linha de importação, cancelamento de reserva)
  document.addEventListener('submit', (event) => {
    const form = event.target;
    event.preventDefault();

    if (form.id === 'quick-search-form') {
      const input = document.getElementById('quick-search-input');
      state.invSearch = input ? input.value : '';
      state.invStatus = 'Todos';
      state.invCategory = 'Todas';
      navigate('estoque');
      return;
    }

    if (form.id === 'item-price-form') {
      const id = form.getAttribute('data-item-price-id');
      const item = state.inventory.find((i) => i.id === id);
      const val = parseReaisToCents(form.elements.price.value);
      if (item && val !== null) {
        item.announcedPriceCents = val;
        item.priceHistory.unshift({
          date: DATA.meta.dataReferencia,
          priceCents: val,
          reason: 'Alteração simulada no protótipo (lucro realizado preservado)',
        });
        renderApp();
        showToast(`Preço anunciado atualizado para ${formatBRL(val)} e registrado no histórico.`);
      } else {
        showToast('Informe um valor válido em reais, por exemplo 1150,00.');
      }
      return;
    }

    if (form.id === 'imp-edit-form') {
      const id = form.getAttribute('data-imp-edit-id');
      const row = state.importRows.find((r) => r.id === id);
      if (row) {
        row.normalizedProduct = form.elements.product.value.trim() || row.originalProduct;
        const costRaw = form.elements.cost.value.trim();
        row.unitCostCents = costRaw === '' ? null : parseReaisToCents(costRaw);
        const qtyRaw = form.elements.qty.value.trim();
        row.quantity = qtyRaw === '' ? null : Math.max(1, parseInt(qtyRaw, 10));
        row.classification = form.elements.classification.value;
        if (row.unitCostCents !== null && row.quantity !== null) {
          row.issueType = 'ok';
          row.issueLabel = 'Corrigida na prévia';
          row.selected = row.classification !== 'Ignorado';
        }
        closeModal();
        renderApp();
        showToast(`Linha ${row.id} atualizada na área de preparação.`);
      }
      return;
    }

    if (form.id === 'cancel-res-form') {
      const id = form.getAttribute('data-cancel-res-id');
      const action = form.elements.depositAction.value;
      const reason = form.elements.reason.value.trim();
      const res = state.reservations.find((r) => r.id === id);
      if (res) {
        const item = state.inventory.find((i) => i.id === res.itemId);
        if (item) {
          item.status = 'Disponível';
          item.statusTone = 'gain';
          item.availableForSale = true;
          item.movements.unshift({
            date: DATA.meta.dataReferencia,
            type: 'Cancelamento de reserva',
            detail: `${res.id} cancelada (${action === 'devolver' ? 'sinal devolvido ao caixa' : 'retenção fundamentada'}): ${reason}.`,
          });
        }
        state.reservations = state.reservations.filter((r) => r.id !== id);
        closeModal();
        renderApp();
        showToast(`Reserva ${res.id} cancelada (${action === 'devolver' ? 'saída de caixa registrada' : 'retenção fundamentada'}). Item liberado.`);
      }
    }
  });

  // Teclado: Escape fecha modal
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeModal();
    }
  });

  window.addEventListener('hashchange', () => syncRouteFromHash(false));

  // Inicialização
  initTheme();
  syncRouteFromHash(true);
})();
